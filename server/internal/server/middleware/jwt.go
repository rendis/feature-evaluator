package middleware

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	jwksRefreshTimeout = 10 * time.Second
	jwksMissCooldown   = 5 * time.Second
	maxOIDCResponse    = 1 << 20
)

var errSigningKeyUnavailable = errors.New("signing key unavailable in JWKS")

type jwksRefresh struct {
	done     chan struct{}
	err      error
	canceled bool
}

// JWTValidator validates JWT tokens against OIDC JWKS.
type JWTValidator struct {
	issuer   string
	audience string

	mu         sync.RWMutex
	jwks       map[string]crypto.PublicKey
	lastFetch  time.Time
	ttl        time.Duration
	jwksURI    string
	discovered time.Time
	retryAfter time.Time
	refresh    *jwksRefresh
	client     *http.Client
}

// NewJWTValidator creates a new JWTValidator.
func NewJWTValidator(issuer, audience string) *JWTValidator {
	return &JWTValidator{
		issuer:   strings.TrimRight(issuer, "/"),
		audience: audience,
		jwks:     make(map[string]crypto.PublicKey),
		ttl:      10 * time.Minute,
		client:   &http.Client{Timeout: jwksRefreshTimeout},
	}
}

// JWTClaims holds the validated claims extracted from a JWT.
type JWTClaims struct {
	Subject       string
	Email         string
	EmailVerified *bool
	Name          string
}

// Validate validates a JWT token and returns extracted claims.
func (v *JWTValidator) Validate(token string) (*JWTClaims, error) {
	return v.ValidateContext(context.Background(), token)
}

// ValidateContext validates a JWT and honors cancellation while looking up signing keys.
func (v *JWTValidator) ValidateContext(ctx context.Context, token string) (*JWTClaims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, errors.New("malformed JWT: expected 3 parts")
	}

	headerBytes, err := base64URLDecode(parts[0])
	if err != nil {
		return nil, fmt.Errorf("decoding JWT header: %w", err)
	}
	var header struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(headerBytes, &header); err != nil {
		return nil, fmt.Errorf("parsing JWT header: %w", err)
	}

	payloadBytes, err := base64URLDecode(parts[1])
	if err != nil {
		return nil, fmt.Errorf("decoding JWT payload: %w", err)
	}
	var claims accessTokenClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return nil, fmt.Errorf("parsing JWT claims: %w", err)
	}

	if err := v.validateClaims(&claims); err != nil {
		return nil, err
	}

	// Verify signature
	signatureBytes, err := base64URLDecode(parts[2])
	if err != nil {
		return nil, fmt.Errorf("decoding JWT signature: %w", err)
	}
	signedContent := parts[0] + "." + parts[1]

	key, err := v.getKey(ctx, header.Kid)
	if err != nil {
		return nil, fmt.Errorf("getting signing key: %w", err)
	}

	if err := verifySignature(header.Alg, key, []byte(signedContent), signatureBytes); err != nil {
		return nil, fmt.Errorf("signature verification failed: %w", err)
	}

	return &JWTClaims{
		Subject:       claims.Sub,
		Email:         claims.Email,
		EmailVerified: claims.EmailVerified,
		Name:          claims.Name,
	}, nil
}

type accessTokenClaims struct {
	Iss           string `json:"iss"`
	Aud           any    `json:"aud"`
	Sub           string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified *bool  `json:"email_verified"`
	Name          string `json:"name"`
	Exp           int64  `json:"exp"`
	Iat           int64  `json:"iat"`
	Nbf           int64  `json:"nbf"`
}

func (v *JWTValidator) validateClaims(claims *accessTokenClaims) error {
	// Validate issuer
	claimIss := strings.TrimRight(claims.Iss, "/")
	if v.issuer == "" || claimIss != v.issuer {
		return errors.New("invalid issuer")
	}

	// Validate audience
	if !v.matchAudience(claims.Aud) {
		return fmt.Errorf("invalid audience")
	}

	// Validate expiration
	now := time.Now().Unix()
	if strings.TrimSpace(claims.Sub) == "" || claims.Exp <= 0 {
		return errors.New("access token requires a subject and expiration")
	}
	if now >= claims.Exp {
		return fmt.Errorf("token expired")
	}
	if claims.Nbf > 0 && now < claims.Nbf {
		return fmt.Errorf("token not yet valid")
	}

	return nil
}

func (v *JWTValidator) matchAudience(aud any) bool {
	if v.audience == "" {
		return false
	}
	switch a := aud.(type) {
	case string:
		return a == v.audience
	case []any:
		for _, item := range a {
			if s, ok := item.(string); ok && s == v.audience {
				return true
			}
		}
	}
	return false
}

func (v *JWTValidator) getKey(ctx context.Context, kid string) (crypto.PublicKey, error) {
	if kid == "" {
		return nil, errSigningKeyUnavailable
	}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		v.mu.RLock()
		key := v.freshKey(kid)
		v.mu.RUnlock()
		if key != nil {
			return key, nil
		}

		key, err := v.refreshKey(ctx, kid)
		if !errors.Is(err, errRefreshCanceled) {
			return key, err
		}
	}
}

// freshKey requires the lock to be held by the caller.
func (v *JWTValidator) freshKey(kid string) crypto.PublicKey {
	if time.Since(v.lastFetch) >= v.ttl {
		return nil
	}
	return v.jwks[kid]
}

var errRefreshCanceled = errors.New("shared JWKS refresh canceled")

func (v *JWTValidator) refreshKey(ctx context.Context, kid string) (crypto.PublicKey, error) {
	v.mu.Lock()
	if key := v.freshKey(kid); key != nil {
		v.mu.Unlock()
		return key, nil
	}
	if active := v.refresh; active != nil {
		v.mu.Unlock()
		return v.waitForRefresh(ctx, kid, active)
	}
	if time.Now().Before(v.retryAfter) {
		v.mu.Unlock()
		return nil, errSigningKeyUnavailable
	}

	attempt := &jwksRefresh{done: make(chan struct{})}
	v.refresh = attempt
	uri, discovered := v.jwksURI, v.discovered
	v.mu.Unlock()

	return v.runRefresh(ctx, kid, attempt, uri, discovered)
}

func (v *JWTValidator) waitForRefresh(ctx context.Context, kid string, active *jwksRefresh) (crypto.PublicKey, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-active.done:
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if active.canceled {
		return nil, errRefreshCanceled
	}
	if active.err != nil {
		return nil, active.err
	}

	v.mu.RLock()
	defer v.mu.RUnlock()
	key := v.freshKey(kid)
	if key == nil {
		return nil, errSigningKeyUnavailable
	}
	return key, nil
}

func (v *JWTValidator) runRefresh(ctx context.Context, kid string, attempt *jwksRefresh, uri string, discovered time.Time) (crypto.PublicKey, error) {
	fetchCtx, cancel := context.WithTimeout(ctx, jwksRefreshTimeout)
	defer cancel()

	snapshot, err := v.loadJWKS(fetchCtx, kid, uri, discovered)
	return v.finishRefresh(ctx, kid, attempt, snapshot, err)
}

func (v *JWTValidator) loadJWKS(ctx context.Context, kid, uri string, discovered time.Time) (*jwksSnapshot, error) {
	discover := uri == "" || time.Since(discovered) >= v.ttl
	if discover {
		var err error
		uri, err = v.discoverJWKS(ctx)
		if err != nil {
			return nil, err
		}
		discovered = time.Now()
	}
	keys, err := v.fetchJWKS(ctx, uri)
	if !discover && keys[kid] == nil && ctx.Err() == nil {
		// The issuer can move the JWKS endpoint along with its signing keys.
		latestURI, discoveryErr := v.discoverJWKS(ctx)
		if discoveryErr == nil {
			discovered = time.Now()
			if latestURI != uri {
				uri = latestURI
				keys, err = v.fetchJWKS(ctx, uri)
			}
		}
	}
	return &jwksSnapshot{keys: keys, uri: uri, discovered: discovered}, err
}

type jwksSnapshot struct {
	keys       map[string]crypto.PublicKey
	uri        string
	discovered time.Time
}

func (v *JWTValidator) finishRefresh(ctx context.Context, kid string, attempt *jwksRefresh, snapshot *jwksSnapshot, err error) (crypto.PublicKey, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	defer close(attempt.done)
	v.refresh = nil

	if canceled := ctx.Err(); canceled != nil && err != nil {
		// A live waiter can take over when the leader's request ends.
		attempt.canceled = true
		return nil, canceled
	}
	attempt.err = err
	if err != nil {
		v.retryAfter = time.Now().Add(jwksMissCooldown)
		v.jwksURI = ""
		return nil, err
	}

	v.jwks, v.jwksURI, v.discovered = snapshot.keys, snapshot.uri, snapshot.discovered
	v.lastFetch = time.Now()
	key := v.jwks[kid]
	if key == nil {
		v.retryAfter = v.lastFetch.Add(jwksMissCooldown)
		return nil, errSigningKeyUnavailable
	}
	return key, ctx.Err()
}

func (v *JWTValidator) discoverJWKS(ctx context.Context) (string, error) {
	var config struct {
		JWKSURI string `json:"jwks_uri"`
	}
	if err := v.readOIDCJSON(ctx, v.issuer+"/.well-known/openid-configuration", &config); err != nil {
		return "", fmt.Errorf("reading OIDC config: %w", err)
	}
	if config.JWKSURI == "" {
		return "", errors.New("OIDC config missing jwks_uri")
	}
	return config.JWKSURI, nil
}

func (v *JWTValidator) readOIDCJSON(ctx context.Context, url string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return errors.New("invalid OIDC endpoint")
	}
	resp, err := v.client.Do(req)
	if err != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
		return errors.New("OIDC endpoint request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("OIDC endpoint returned HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxOIDCResponse+1))
	if err != nil {
		return errors.New("reading OIDC response body failed")
	}
	if len(body) > maxOIDCResponse {
		return errors.New("OIDC response too large")
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return errors.New("invalid OIDC JSON response")
	}
	return nil
}

func (v *JWTValidator) fetchJWKS(ctx context.Context, uri string) (map[string]crypto.PublicKey, error) {
	var jwks struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if err := v.readOIDCJSON(ctx, uri, &jwks); err != nil {
		return nil, fmt.Errorf("reading JWKS: %w", err)
	}

	newKeys := make(map[string]crypto.PublicKey, len(jwks.Keys))
	for _, raw := range jwks.Keys {
		var key struct {
			Kid string `json:"kid"`
			Kty string `json:"kty"`
			// RSA
			N string `json:"n"`
			E string `json:"e"`
			// EC
			Crv string `json:"crv"`
			X   string `json:"x"`
			Y   string `json:"y"`
			// x509
			X5c []string `json:"x5c"`
		}
		if err := json.Unmarshal(raw, &key); err != nil {
			continue
		}

		var pubKey crypto.PublicKey
		switch key.Kty {
		case "RSA":
			pubKey = parseRSAKey(key.N, key.E)
		case "EC":
			pubKey = parseECKey(key.Crv, key.X, key.Y)
		default:
			if len(key.X5c) > 0 {
				pubKey = parseX5C(key.X5c[0])
			}
		}

		if pubKey != nil && key.Kid != "" {
			newKeys[key.Kid] = pubKey
		}
	}

	return newKeys, nil
}

func parseRSAKey(nStr, eStr string) *rsa.PublicKey {
	nBytes, err := base64URLDecode(nStr)
	if err != nil {
		return nil
	}
	eBytes, err := base64URLDecode(eStr)
	if err != nil {
		return nil
	}
	n := new(big.Int).SetBytes(nBytes)
	e := 0
	for _, b := range eBytes {
		e = e<<8 + int(b)
	}
	return &rsa.PublicKey{N: n, E: e}
}

func parseECKey(crv, xStr, yStr string) *ecdsa.PublicKey {
	xBytes, err := base64URLDecode(xStr)
	if err != nil {
		return nil
	}
	yBytes, err := base64URLDecode(yStr)
	if err != nil {
		return nil
	}
	var curve elliptic.Curve
	switch crv {
	case "P-256":
		curve = elliptic.P256()
	case "P-384":
		curve = elliptic.P384()
	case "P-521":
		curve = elliptic.P521()
	default:
		return nil
	}
	return &ecdsa.PublicKey{Curve: curve, X: new(big.Int).SetBytes(xBytes), Y: new(big.Int).SetBytes(yBytes)}
}

func parseX5C(certStr string) crypto.PublicKey {
	certBytes, err := base64.StdEncoding.DecodeString(certStr)
	if err != nil {
		block, _ := pem.Decode([]byte("-----BEGIN CERTIFICATE-----\n" + certStr + "\n-----END CERTIFICATE-----"))
		if block == nil {
			return nil
		}
		certBytes = block.Bytes
	}
	cert, err := x509.ParseCertificate(certBytes)
	if err != nil {
		return nil
	}
	return cert.PublicKey
}

func verifySignature(alg string, key crypto.PublicKey, signed, signature []byte) error {
	switch alg {
	case "RS256":
		return verifyRSA(crypto.SHA256, key, signed, signature)
	case "RS384":
		return verifyRSA(crypto.SHA384, key, signed, signature)
	case "RS512":
		return verifyRSA(crypto.SHA512, key, signed, signature)
	case "ES256":
		return verifyECDSA(crypto.SHA256, elliptic.P256(), key, signed, signature)
	case "ES384":
		return verifyECDSA(crypto.SHA384, elliptic.P384(), key, signed, signature)
	case "ES512":
		return verifyECDSA(crypto.SHA512, elliptic.P521(), key, signed, signature)
	default:
		return fmt.Errorf("unsupported algorithm: %s", alg)
	}
}

func verifyRSA(hash crypto.Hash, key crypto.PublicKey, signed, signature []byte) error {
	rsaKey, ok := key.(*rsa.PublicKey)
	if !ok {
		return errors.New("key is not RSA")
	}
	h := hash.New()
	h.Write(signed)
	return rsa.VerifyPKCS1v15(rsaKey, hash, h.Sum(nil), signature)
}

func verifyECDSA(hash crypto.Hash, curve elliptic.Curve, key crypto.PublicKey, signed, signature []byte) error {
	ecKey, ok := key.(*ecdsa.PublicKey)
	if !ok {
		return errors.New("key is not ECDSA")
	}
	if ecKey.Curve != curve {
		return errors.New("ECDSA curve does not match the signing algorithm")
	}
	h := hash.New()
	h.Write(signed)
	digest := h.Sum(nil)
	width := (curve.Params().BitSize + 7) / 8
	// RFC 7518 encodes the signature as fixed-width, big-endian R followed by S.
	if len(signature) == 2*width {
		r := new(big.Int).SetBytes(signature[:width])
		s := new(big.Int).SetBytes(signature[width:])
		if ecdsa.Verify(ecKey, digest, r, s) {
			return nil
		}
	}
	// Continue accepting ASN.1 signatures from existing issuers.
	if ecdsa.VerifyASN1(ecKey, digest, signature) {
		return nil
	}
	return errors.New("ECDSA signature verification failed")
}

func base64URLDecode(s string) ([]byte, error) {
	// Pad if necessary
	switch len(s) % 4 {
	case 2:
		s += "=="
	case 3:
		s += "="
	}
	return base64.URLEncoding.DecodeString(s)
}

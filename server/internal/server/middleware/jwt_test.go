package middleware

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/config"
)

func TestJWTValidatorRefreshesForNewSigningKey(t *testing.T) {
	issuer := newTestIssuer(t)
	old, next := newTestSigningKey(t, "old"), newTestSigningKey(t, "next")
	issuer.publish(old)
	validator := NewJWTValidator(issuer.url, "review")
	oldToken := issuer.token(t, old, time.Now().Add(time.Hour))
	validateJWT(t, validator, oldToken)

	issuer.publish(old, next)
	pause := issuer.pauseNextFetch()
	nextToken := issuer.token(t, next, time.Now().Add(time.Hour))
	results := validateConcurrently(t.Context(), validator, nextToken, 12)
	waitForSignal(t, pause.started)

	// Requests using a key already in cache keep working as the new set is fetched.
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if _, err := validator.ValidateContext(ctx, oldToken); err != nil {
		t.Fatalf("known signing key during refresh: %v", err)
	}

	close(pause.release)
	for range 12 {
		if err := <-results; err != nil {
			t.Fatalf("new signing key: %v", err)
		}
	}
	if n := issuer.jwksCalls.Load(); n != 2 {
		t.Fatalf("JWKS requests = %d, want 2", n)
	}
	if n := issuer.discoveryCalls.Load(); n != 1 {
		t.Fatalf("discovery requests = %d, want 1", n)
	}
}

func TestJWTValidatorFindsNewSigningKeyAfterJWKSEndpointMoves(t *testing.T) {
	issuer := newTestIssuer(t)
	old, next := newTestSigningKey(t, "old"), newTestSigningKey(t, "next")
	issuer.publish(old)
	validator := NewJWTValidator(issuer.url, "review")
	validateJWT(t, validator, issuer.token(t, old, time.Now().Add(time.Hour)))

	issuer.publish(next)
	issuer.endpointMoved.Store(true)
	validateJWT(t, validator, issuer.token(t, next, time.Now().Add(time.Hour)))

	if n := issuer.discoveryCalls.Load(); n != 2 {
		t.Fatalf("discovery requests after endpoint moved = %d, want 2", n)
	}
	if n := issuer.jwksCalls.Load(); n != 3 {
		t.Fatalf("JWKS requests after endpoint moved = %d, want 3", n)
	}
}

func TestJWTValidatorExpiresTokensAndCachedKeys(t *testing.T) {
	issuer := newTestIssuer(t)
	old, next := newTestSigningKey(t, "old"), newTestSigningKey(t, "next")
	issuer.publish(old)
	validator := NewJWTValidator(issuer.url, "review")
	oldToken := issuer.token(t, old, time.Now().Add(time.Hour))
	validateJWT(t, validator, oldToken)

	if _, err := validator.Validate(issuer.token(t, old, time.Now())); err == nil {
		t.Fatal("accepted a token at or after its expiration")
	}
	if n := issuer.jwksCalls.Load(); n != 1 {
		t.Fatalf("expired token caused a refresh: %d total JWKS requests", n)
	}

	issuer.publish(next)
	expireSigningKeys(validator)
	if _, err := validator.Validate(oldToken); !errors.Is(err, errSigningKeyUnavailable) {
		t.Fatalf("retired signing key after cache expiration: %v", err)
	}
	validateJWT(t, validator, issuer.token(t, next, time.Now().Add(time.Hour)))
	for range 5 {
		if _, err := validator.Validate(oldToken); !errors.Is(err, errSigningKeyUnavailable) {
			t.Fatalf("retired signing key during cooldown: %v", err)
		}
	}
	if n := issuer.jwksCalls.Load(); n != 2 {
		t.Fatalf("retired signing key triggered redundant refreshes: %d total JWKS requests", n)
	}
}

func TestJWTValidatorStopsUsingExpiredCacheWhenIssuerUnavailable(t *testing.T) {
	issuer := newTestIssuer(t)
	key := newTestSigningKey(t, "active")
	issuer.publish(key)
	validator := NewJWTValidator(issuer.url, "review")
	token := issuer.token(t, key, time.Now().Add(time.Hour))
	validateJWT(t, validator, token)

	issuer.unavailable.Store(true)
	validateJWT(t, validator, token)
	expireSigningKeys(validator)
	for range 3 {
		if _, err := validator.Validate(token); err == nil {
			t.Fatal("used an expired signing key while JWKS endpoint was unavailable")
		}
	}
	if n := issuer.jwksCalls.Load(); n != 2 {
		t.Fatalf("JWKS requests during outage = %d, want 2", n)
	}
}

func TestJWTValidatorCancelsRefreshAndLetsLiveRequestContinue(t *testing.T) {
	issuer := newTestIssuer(t)
	key := newTestSigningKey(t, "active")
	issuer.publish(key)
	validator := NewJWTValidator(issuer.url, "review")
	token := issuer.token(t, key, time.Now().Add(time.Hour))

	pause := issuer.pauseNextFetch()
	leader, cancelLeader := context.WithCancel(t.Context())
	defer cancelLeader()
	first := validateConcurrently(leader, validator, token, 1)
	waitForSignal(t, pause.started)

	waiter, cancelWaiter := context.WithCancel(t.Context())
	defer cancelWaiter()
	canceled := validateConcurrently(waiter, validator, token, 1)
	live := validateConcurrently(t.Context(), validator, token, 1)
	cancelWaiter()
	if err := <-canceled; !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled waiter: %v", err)
	}
	cancelLeader()
	waitForSignal(t, pause.canceled)
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled leader: %v", err)
	}
	if err := <-live; err != nil {
		t.Fatalf("live request after cancellation: %v", err)
	}
	if n := issuer.jwksCalls.Load(); n != 2 {
		t.Fatalf("JWKS requests after cancellation = %d, want 2", n)
	}
}

func TestJWTValidatorECDSAFormats(t *testing.T) {
	tests := []struct {
		alg   string
		curve elliptic.Curve
		hash  crypto.Hash
	}{
		{"ES256", elliptic.P256(), crypto.SHA256},
		{"ES384", elliptic.P384(), crypto.SHA384},
		{"ES512", elliptic.P521(), crypto.SHA512},
	}
	for _, test := range tests {
		t.Run(test.alg, func(t *testing.T) {
			issuer := newTestIssuer(t)
			key := newTestSigningKeyFor(t, "active", test.curve, test.alg, test.hash)
			issuer.publish(key)
			validator := NewJWTValidator(issuer.url, "review")
			expires := time.Now().Add(time.Hour)
			validateJWT(t, validator, issuer.token(t, key, expires))
			validateJWT(t, validator, issuer.tokenWithFormat(t, key, expires, true))
		})
	}
}

func TestJWTValidatorRequiresCurveForECDSAAlgorithm(t *testing.T) {
	issuer := newTestIssuer(t)
	key := newTestSigningKeyFor(t, "active", elliptic.P384(), "ES256", crypto.SHA256)
	issuer.publish(key)
	validator := NewJWTValidator(issuer.url, "review")

	for _, legacy := range []bool{false, true} {
		token := issuer.tokenWithFormat(t, key, time.Now().Add(time.Hour), legacy)
		if _, err := validator.Validate(token); err == nil {
			t.Fatal("accepted an ES256 signature using the wrong curve")
		}
	}
}

type testSigningKey struct {
	id   string
	alg  string
	hash crypto.Hash
	key  *ecdsa.PrivateKey
}

func newTestSigningKey(t *testing.T, id string) testSigningKey {
	t.Helper()
	return newTestSigningKeyFor(t, id, elliptic.P256(), "ES256", crypto.SHA256)
}

func newTestSigningKeyFor(t *testing.T, id string, curve elliptic.Curve, alg string, hash crypto.Hash) testSigningKey {
	t.Helper()
	key, err := ecdsa.GenerateKey(curve, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return testSigningKey{id: id, alg: alg, hash: hash, key: key}
}

type testJWKS struct {
	Keys []map[string]string `json:"keys"`
}

type testFetchPause struct {
	started  chan struct{}
	canceled chan struct{}
	release  chan struct{}
}

type testIssuer struct {
	url            string
	keys           atomic.Pointer[testJWKS]
	pause          atomic.Pointer[testFetchPause]
	discoveryCalls atomic.Int32
	jwksCalls      atomic.Int32
	unavailable    atomic.Bool
	endpointMoved  atomic.Bool
}

func newTestIssuer(t *testing.T) *testIssuer {
	t.Helper()
	issuer := &testIssuer{}
	server := httptest.NewServer(http.HandlerFunc(issuer.serveHTTP))
	t.Cleanup(server.Close)
	issuer.url = server.URL
	return issuer
}

func (i *testIssuer) serveHTTP(w http.ResponseWriter, r *http.Request) {
	path := "/jwks"
	if i.endpointMoved.Load() {
		path = "/new-jwks"
	}
	switch r.URL.Path {
	case "/.well-known/openid-configuration":
		i.discoveryCalls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]string{"jwks_uri": i.url + path})
	case "/jwks", "/new-jwks":
		i.jwksCalls.Add(1)
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		i.serveJWKS(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (i *testIssuer) serveJWKS(w http.ResponseWriter, r *http.Request) {
	if pause := i.pause.Swap(nil); pause != nil {
		close(pause.started)
		select {
		case <-r.Context().Done():
			close(pause.canceled)
			return
		case <-pause.release:
		}
	}
	if i.unavailable.Load() {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	_ = json.NewEncoder(w).Encode(i.keys.Load())
}

func (i *testIssuer) pauseNextFetch() *testFetchPause {
	pause := &testFetchPause{
		started: make(chan struct{}), canceled: make(chan struct{}), release: make(chan struct{}),
	}
	i.pause.Store(pause)
	return pause
}

func (i *testIssuer) publish(keys ...testSigningKey) {
	set := &testJWKS{Keys: make([]map[string]string, 0, len(keys))}
	encode := base64.RawURLEncoding.EncodeToString
	for _, key := range keys {
		set.Keys = append(set.Keys, map[string]string{
			"kid": key.id, "kty": "EC", "crv": key.key.Params().Name,
			"x": encode(key.key.X.Bytes()), "y": encode(key.key.Y.Bytes()),
		})
	}
	i.keys.Store(set)
}

func (i *testIssuer) token(t *testing.T, key testSigningKey, expires time.Time) string {
	t.Helper()
	return i.tokenWithFormat(t, key, expires, false)
}

func (i *testIssuer) tokenWithFormat(t *testing.T, key testSigningKey, expires time.Time, legacy bool) string {
	t.Helper()
	return i.signClaims(t, key, legacy, map[string]any{
		"iss": i.url, "aud": "review", "sub": "synthetic", "email": "dev@local.dev", "exp": expires.Unix(),
	})
}

func (i *testIssuer) signClaims(t *testing.T, key testSigningKey, legacy bool, payload map[string]any) string {
	t.Helper()
	header, err := json.Marshal(map[string]string{"alg": key.alg, "kid": key.id})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.RawURLEncoding.EncodeToString
	content := encode(header) + "." + encode(claims)
	hash := key.hash.New()
	hash.Write([]byte(content))
	r, s, err := ecdsa.Sign(rand.Reader, key.key, hash.Sum(nil))
	if err != nil {
		t.Fatal(err)
	}
	if legacy {
		der, err := asn1.Marshal(struct{ R, S *big.Int }{r, s})
		if err != nil {
			t.Fatal(err)
		}
		return content + "." + encode(der)
	}
	width := (key.key.Params().BitSize + 7) / 8
	signature := make([]byte, width*2)
	r.FillBytes(signature[:width])
	s.FillBytes(signature[width:])
	return content + "." + encode(signature)
}

func validateJWT(t *testing.T, validator *JWTValidator, token string) {
	t.Helper()
	claims, err := validator.ValidateContext(t.Context(), token)
	if err != nil {
		t.Fatal(err)
	}
	if claims.Subject != "synthetic" || claims.Email != "dev@local.dev" {
		t.Fatal("validation did not return the synthetic identity")
	}
}

func validateConcurrently(ctx context.Context, validator *JWTValidator, token string, count int) <-chan error {
	results := make(chan error, count)
	for range count {
		go func() {
			_, err := validator.ValidateContext(ctx, token)
			results <- err
		}()
	}
	return results
}

func expireSigningKeys(v *JWTValidator) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.lastFetch = time.Now().Add(-v.ttl)
}

func waitForSignal(t *testing.T, signal <-chan struct{}) {
	t.Helper()
	select {
	case <-signal:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for synthetic issuer")
	}
}

func TestWorkspaceIdentityClaims(t *testing.T) {
	issuer := newTestIssuer(t)
	key := newTestSigningKey(t, "active")
	issuer.publish(key)
	validator := NewJWTValidator(issuer.url, "review")
	router := gin.New()
	router.GET("/", WorkspaceReadAuth(config.AuthConfig{}, validator), func(c *gin.Context) { c.Status(http.StatusNoContent) })
	for _, tc := range []struct {
		name   string
		claims map[string]any
		status int
	}{
		{"legacy provider", nil, http.StatusNoContent},
		{"verified", map[string]any{"email_verified": true}, http.StatusNoContent},
		{"unverified", map[string]any{"email_verified": false}, http.StatusUnauthorized},
		{"no email", map[string]any{"email": nil}, http.StatusUnauthorized},
		{"malformed email", map[string]any{"email": "<account@example.test>"}, http.StatusUnauthorized},
		{"no subject", map[string]any{"sub": ""}, http.StatusUnauthorized},
		{"no expiry", map[string]any{"exp": nil}, http.StatusUnauthorized},
		{"negative expiry", map[string]any{"exp": -1}, http.StatusUnauthorized},
	} {
		t.Run(tc.name, func(t *testing.T) {
			payload := map[string]any{"iss": issuer.url, "aud": "review", "sub": "synthetic", "email": "dev@local.dev", "exp": time.Now().Add(time.Hour).Unix()}
			for k, v := range tc.claims {
				if v == nil {
					delete(payload, k)
				} else {
					payload[k] = v
				}
			}
			token := issuer.signClaims(t, key, false, payload)
			response := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.Header.Set("Authorization", "Bearer "+token)
			router.ServeHTTP(response, req)
			if response.Code != tc.status {
				t.Fatalf("status %d, expected %d", response.Code, tc.status)
			}
		})
	}
}

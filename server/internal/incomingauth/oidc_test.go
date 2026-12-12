package incomingauth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
)

func TestValidateDraftOIDCStandardAcceptsValidJWT(t *testing.T) {
	t.Parallel()

	serverURL, privateKey := newOIDCTestServer(t, nil)
	validator := NewValidator(nil, nil)

	token := mustSignJWT(t, privateKey, serverURL, "feature-evaluator", time.Now().Add(time.Hour))
	result, err := validator.ValidateDraft(context.Background(), &authprofile.Profile{
		Type: authprofile.TypeOIDCStandard,
		Config: map[string]any{
			"issuer":   serverURL,
			"audience": "feature-evaluator",
		},
	}, nil, map[string]any{
		"headers": map[string]any{
			"authorization": "Bearer " + token,
		},
	})
	if err != nil {
		t.Fatalf("ValidateDraft() error = %v", err)
	}
	if result.Subject != "user-123" || result.Email != "user@example.com" || result.Name != "OIDC User" {
		t.Fatalf("missing verified claims: %+v", result.AuthValidationResult)
	}
	if !result.Authenticated || !result.Attempted {
		t.Fatalf("ValidateDraft() = %+v, want authenticated attempted result", result.AuthValidationResult)
	}
}

func TestValidateDraftOIDCStandardRejectsAudienceMismatch(t *testing.T) {
	t.Parallel()

	serverURL, privateKey := newOIDCTestServer(t, nil)
	validator := NewValidator(nil, nil)

	token := mustSignJWT(t, privateKey, serverURL, "wrong-audience", time.Now().Add(time.Hour))
	result, err := validator.ValidateDraft(context.Background(), &authprofile.Profile{
		Type: authprofile.TypeOIDCStandard,
		Config: map[string]any{
			"issuer":   serverURL,
			"audience": "feature-evaluator",
		},
	}, nil, map[string]any{
		"headers": map[string]any{
			"authorization": "Bearer " + token,
		},
	})
	if err != nil {
		t.Fatalf("ValidateDraft() error = %v", err)
	}
	if result.Subject != "" || result.Email != "" || result.Name != "" {
		t.Fatal("rejected token returned identity claims")
	}
	if result.Authenticated {
		t.Fatalf("Authenticated = true, want false")
	}
	if !result.Attempted {
		t.Fatalf("Attempted = false, want true")
	}
	if got := fmt.Sprint(result.Details["reason"]); got == "" {
		t.Fatal("expected rejection reason in details")
	}
}

func TestOIDCProfileCancelsJWKSRequest(t *testing.T) {
	started, stopped, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	defer close(release)
	issuer, key := newOIDCTestServer(t, func(ctx context.Context) {
		close(started)
		select {
		case <-ctx.Done():
			close(stopped)
		case <-release:
		}
	})
	validator := NewValidator(nil, nil)
	profile := draftOIDCProfile(issuer, "review")
	token := mustSignJWT(t, key, issuer, "review", time.Now().Add(time.Hour))
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	errs := make(chan error, 1)
	go func() {
		_, err := validator.ValidateDraft(ctx, profile, nil, bearerInput(token))
		errs <- err
	}()

	awaitIssuer(t, started)
	cancel()
	awaitIssuer(t, stopped)
	select {
	case err := <-errs:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("ValidateDraft cancellation: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("validation did not return after cancellation")
	}
}

func TestOIDCProfileChangesSelectCurrentIssuerAndAudience(t *testing.T) {
	issuerA, keyA := newOIDCTestServer(t, nil)
	issuerB, keyB := newOIDCTestServer(t, nil)
	validator := NewValidator(nil, nil)
	expires := time.Now().Add(time.Hour)
	profile := draftOIDCProfile(issuerA, "first")
	oldToken := mustSignJWT(t, keyA, issuerA, "first", expires)
	reviewOIDCToken(t, validator, profile, oldToken, true)

	profile.Config["audience"] = "second"
	audienceToken := mustSignJWT(t, keyA, issuerA, "second", expires)
	reviewOIDCToken(t, validator, profile, oldToken, false)
	reviewOIDCToken(t, validator, profile, audienceToken, true)

	profile.Config["issuer"] = issuerB
	issuerToken := mustSignJWT(t, keyB, issuerB, "second", expires)
	reviewOIDCToken(t, validator, profile, audienceToken, false)
	reviewOIDCToken(t, validator, profile, issuerToken, true)
}

func TestOIDCValidatorCacheBoundsAndReusesConcurrentValidation(t *testing.T) {
	var fetches atomic.Int32
	issuer, key := newOIDCTestServer(t, func(context.Context) { fetches.Add(1) })
	validator := NewValidator(nil, nil)
	token := mustSignJWT(t, key, issuer, "review", time.Now().Add(time.Hour))

	const workers = 12
	start := make(chan struct{})
	verdicts := make(chan bool, workers)
	for range workers {
		go func() {
			<-start
			result, err := validator.ValidateDraft(t.Context(), draftOIDCProfile(issuer, "review"), nil, bearerInput(token))
			verdicts <- err == nil && result.Authenticated
		}()
	}
	close(start)
	for range workers {
		if !<-verdicts {
			t.Fatal("concurrent evaluation did not validate")
		}
	}
	if count := fetches.Load(); count != 1 {
		t.Fatalf("concurrent evaluations fetched JWKS %d times, want 1", count)
	}

	for n := range oidcValidatorLimit {
		validator.oidcValidator(issuer, fmt.Sprintf("other-%d", n))
	}
	if got := validator.oidc.Len(); got != oidcValidatorLimit {
		t.Fatalf("validator cache size = %d, want %d", got, oidcValidatorLimit)
	}
	reviewOIDCToken(t, validator, draftOIDCProfile(issuer, "review"), token, true)
	if count := fetches.Load(); count != 2 {
		t.Fatalf("after eviction, JWKS fetched %d times total, want 2", count)
	}
}

func draftOIDCProfile(issuer, audience string) *authprofile.Profile {
	return &authprofile.Profile{
		Type: authprofile.TypeOIDCStandard,
		Config: map[string]any{
			"issuer":   issuer,
			"audience": audience,
		},
	}
}

func bearerInput(token string) map[string]any {
	return map[string]any{"headers": map[string]any{"authorization": "Bearer " + token}}
}

func reviewOIDCToken(t *testing.T, validator *Validator, profile *authprofile.Profile, token string, want bool) {
	t.Helper()
	result, err := validator.ValidateDraft(t.Context(), profile, nil, bearerInput(token))
	if err != nil {
		t.Fatalf("validating profile: %v", err)
	}
	if !result.Attempted || result.Authenticated != want {
		t.Fatalf("authentication = %t, attempted = %t, want %t and attempted", result.Authenticated, result.Attempted, want)
	}
}

func awaitIssuer(t *testing.T, signal <-chan struct{}) {
	t.Helper()
	select {
	case <-signal:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for synthetic issuer")
	}
}

func newOIDCTestServer(t *testing.T, onJWKS func(context.Context)) (string, *rsa.PrivateKey) {
	t.Helper()

	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("GenerateKey() error = %v", err)
	}

	var serverURL string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]string{
				"jwks_uri": serverURL + "/keys",
			})
		case "/keys":
			if onJWKS != nil {
				onJWKS(r.Context())
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"keys": []map[string]any{
					{
						"kty": "RSA",
						"use": "sig",
						"kid": "test-kid",
						"alg": "RS256",
						"n":   base64.RawURLEncoding.EncodeToString(privateKey.N.Bytes()),
						"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(privateKey.E)).Bytes()),
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	})

	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	serverURL = server.URL
	return server.URL, privateKey
}

func mustSignJWT(t *testing.T, key *rsa.PrivateKey, issuer, audience string, exp time.Time) string {
	t.Helper()

	header, err := json.Marshal(map[string]any{
		"alg": "RS256",
		"kid": "test-kid",
		"typ": "JWT",
	})
	if err != nil {
		t.Fatalf("json.Marshal(header) error = %v", err)
	}

	payload, err := json.Marshal(map[string]any{
		"iss":   issuer,
		"aud":   audience,
		"sub":   "user-123",
		"email": "user@example.com",
		"name":  "OIDC User",
		"exp":   exp.Unix(),
		"iat":   time.Now().Add(-time.Minute).Unix(),
		"nbf":   time.Now().Add(-time.Minute).Unix(),
	})
	if err != nil {
		t.Fatalf("json.Marshal(payload) error = %v", err)
	}

	encodedHeader := base64.RawURLEncoding.EncodeToString(header)
	encodedPayload := base64.RawURLEncoding.EncodeToString(payload)
	signedContent := encodedHeader + "." + encodedPayload

	digest := sha256.Sum256([]byte(signedContent))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatalf("SignPKCS1v15() error = %v", err)
	}

	return signedContent + "." + base64.RawURLEncoding.EncodeToString(signature)
}

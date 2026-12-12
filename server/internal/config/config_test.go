package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLoadRuntimeLimits(t *testing.T) {
	t.Setenv("AUTH_DISABLED", "true")
	t.Setenv("DEV_USER_ROLE", "owner")
	t.Setenv("POSTGRES_MAX_CONNS", "1")
	t.Setenv("POSTGRES_MIN_CONNS", "")
	t.Setenv("SERVER_SHUTDOWN_TIMEOUT", "1500ms")
	cfg, err := Load("")
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Auth.Disabled || cfg.Postgres.MinConns != 1 || cfg.Server.ShutdownTimeout != 1500*time.Millisecond {
		t.Fatal("expected development mode, a single connection and a 1.5s shutdown budget")
	}
	t.Setenv("POSTGRES_MAX_CONNS", "200")
	t.Setenv("POSTGRES_MIN_CONNS", "0")
	cfg, err = Load("")
	if err != nil || cfg.Postgres.MaxConns != 100 || cfg.Postgres.MinConns != 0 {
		t.Fatalf("expected the existing pool cap and zero minimum, error %v", err)
	}
}

func TestLoadRejectsInvalidRuntimeLimits(t *testing.T) {
	t.Setenv("AUTH_DISABLED", "true")
	t.Setenv("POSTGRES_MAX_CONNS", "20")
	for _, tc := range []struct{ key, value string }{
		{"SERVER_HOST", "localhost:3000"}, {"SERVER_PORT", "0"}, {"SERVER_PORT", "65536"}, {"SERVER_PORT", "bad"},
		{"SERVER_SHUTDOWN_TIMEOUT", "-1s"}, {"SERVER_SHUTDOWN_TIMEOUT", "invalid"},
		{"POSTGRES_CONNECT_TIMEOUT", "0s"}, {"POSTGRES_MAX_CONN_LIFETIME", "invalid"},
		{"POSTGRES_MAX_CONN_IDLE_TIME", "-1m"}, {"POSTGRES_HEALTHCHECK_PERIOD", "0s"},
		{"POSTGRES_MAX_CONNS", "-1"}, {"POSTGRES_MIN_CONNS", "21"}, {"POSTGRES_MIN_CONNS", "invalid"},
		{"RATE_LIMIT_EVAL", "0"}, {"RATE_LIMIT_ADMIN", "-20"}, {"DEV_USER_ROLE", "invalid"},
	} {
		t.Run(tc.key+"="+tc.value, func(t *testing.T) {
			t.Setenv(tc.key, tc.value)
			if _, err := Load(""); err == nil || !strings.Contains(err.Error(), tc.key) {
				t.Fatalf("expected an error naming %s, got %v", tc.key, err)
			}
		})
	}
}

func TestLoadNormalizesOrigins(t *testing.T) {
	t.Setenv("CORS_ALLOW_ORIGINS", " https://Console.Example.com ,https://console.example.com ")

	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load() error = %v, want nil", err)
	}

	if len(cfg.CORS.AllowOrigins) != 1 || cfg.CORS.AllowOrigins[0] != "https://console.example.com" {
		t.Fatalf("CORS.AllowOrigins = %#v, want normalized deduplicated origin", cfg.CORS.AllowOrigins)
	}
}

func TestLoadRejectsInvalidCORSOrigin(t *testing.T) {
	t.Setenv("CORS_ALLOW_ORIGINS", "https://console.example.com/app")

	_, err := Load("")
	if err == nil {
		t.Fatal("Load() error = nil, want non-nil")
	}
}

func TestLoadRedactsInvalidCORSOrigin(t *testing.T) {
	t.Setenv("CORS_ALLOW_ORIGINS", "https://user:never-log-this@console.example.com")
	_, err := Load("")
	if err == nil || !strings.Contains(err.Error(), "CORS_ALLOW_ORIGINS") || strings.Contains(err.Error(), "never-log-this") {
		t.Fatal("expected a diagnostic naming the setting and omitting its value")
	}
}

func TestLoadTrustedProxies(t *testing.T) {
	t.Setenv("SERVER_TRUSTED_PROXIES", "")
	cfg, err := Load("")
	if err != nil || cfg.Server.TrustedProxies != nil {
		t.Fatal("expected no trusted proxies by default")
	}
	t.Setenv("SERVER_TRUSTED_PROXIES", " 10.0.0.1, 2001:db8::/32, 192.0.2.0/24 ")
	cfg, err = Load("")
	if err != nil || len(cfg.Server.TrustedProxies) != 3 || cfg.Server.TrustedProxies[1] != "2001:db8::/32" {
		t.Fatal("addresses and CIDRs should be accepted")
	}
	t.Setenv("SERVER_TRUSTED_PROXIES", "example.com")
	if _, err = Load(""); err == nil {
		t.Fatal("expected invalid proxy configuration to be rejected")
	}
}

func TestLoadEnvFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.env")
	contents := `# Example
 SERVER_HOST=::1
 SERVER_PORT=8091 # overridden by the shell
 SERVER_SHUTDOWN_TIMEOUT=3s  # drain time
 AUTH_DISABLED=true  # development
 DEV_USER_EMAIL="test@example.com"
 REDIS_PASSWORD='text with # and $ signs'
 `
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"AUTH_DISABLED", "DEV_USER_EMAIL", "REDIS_PASSWORD", "SERVER_SHUTDOWN_TIMEOUT", "SERVER_HOST"} {
		t.Setenv(key, "")
	}
	t.Setenv("SERVER_PORT", "9091")
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Server.Host != "::1" || cfg.Server.Port != 9091 || cfg.Server.ShutdownTimeout != 3*time.Second || !cfg.Auth.Disabled ||
		cfg.Auth.DevUserEmail != "test@example.com" || cfg.Redis.RedisPassword != "text with # and $ signs" {
		t.Fatal("expected dotenv comments, quoting and exported port precedence")
	}
	if os.Getenv("REDIS_PASSWORD") != "" {
		t.Fatal("config must not export secrets to the process")
	}
}

func TestLoadEnvFileInvalid(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	if _, err := Load(path); err == nil {
		t.Fatal("expected missing file to be reported")
	}
	if err := os.WriteFile(path, []byte("not a key: never-log-this"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || strings.Contains(err.Error(), "never-log-this") {
		t.Fatal("expected redacted parse error")
	}
}

func TestOIDCConfig(t *testing.T) {
	t.Setenv("AUTH_DISABLED", "false")
	for _, tc := range []struct{ issuer, audience, bad string }{
		{"", "", ""},
		{"http://127.0.0.1:9090", "console", ""},
		{"https://accounts.example.test/realms/local", "admin", ""},
		{"https://accounts.example.test", "", "OIDC_AUDIENCE"},
		{"", "console", "OIDC_ISSUER"},
		{"accounts.example.test", "review", "OIDC_ISSUER"},
		{"https://example.test?code=example", "console", "OIDC_ISSUER"},
	} {
		t.Setenv("OIDC_ISSUER", tc.issuer)
		t.Setenv("OIDC_AUDIENCE", tc.audience)
		_, err := Load("")
		if tc.bad == "" && err != nil {
			t.Fatal(err)
		}
		if tc.bad != "" && (err == nil || !strings.Contains(err.Error(), tc.bad)) {
			t.Fatalf("expected rejection naming %s", tc.bad)
		}
	}
}

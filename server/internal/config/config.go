package config

import (
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/securitypolicy"
	"github.com/spf13/viper"
)

// Config holds all application configuration.
type Config struct {
	Server    ServerConfig
	Postgres  PostgresConfig
	Redis     RedisConfig
	Auth      AuthConfig
	OIDC      OIDCConfig
	CORS      CORSConfig
	RateLimit RateLimitConfig
	Log       LogConfig
}

// ServerConfig holds HTTP server settings.
type ServerConfig struct {
	Host            string
	Port            int
	ShutdownTimeout time.Duration
	SwaggerUI       bool
	TrustedProxies  []string
}

// PostgresConfig holds PostgreSQL connection settings.
type PostgresConfig struct {
	DatabaseURL       string
	MaxConns          int32
	MinConns          int32
	MaxConnLifetime   time.Duration
	MaxConnIdleTime   time.Duration
	HealthcheckPeriod time.Duration
	ConnectTimeout    time.Duration
}

// RedisConfig holds Redis connection settings.
type RedisConfig struct {
	URI           string
	RedisPassword string
}

// AuthConfig holds authentication settings.
type AuthConfig struct {
	Disabled         bool
	DevUserEmail     string
	DevUserRole      string
	SecretsMasterKey string
}

// OIDCConfig holds OIDC provider settings.
type OIDCConfig struct {
	Issuer   string
	Audience string
}

// CORSConfig holds CORS settings.
type CORSConfig struct {
	AllowOrigins []string
}

// RateLimitConfig holds rate limiting settings.
type RateLimitConfig struct {
	EvalPerSecond  int
	AdminPerSecond int
}

// LogConfig holds logging settings.
type LogConfig struct {
	Level  string
	Format string
}

func setDefaults(v *viper.Viper) {
	v.SetDefault("SERVER_PORT", 8080)
	v.SetDefault("SERVER_SHUTDOWN_TIMEOUT", "10s")
	v.SetDefault("POSTGRES_MAX_CONNS", 20)
	v.SetDefault("POSTGRES_MAX_CONN_LIFETIME", "30m")
	v.SetDefault("POSTGRES_MAX_CONN_IDLE_TIME", "5m")
	v.SetDefault("POSTGRES_HEALTHCHECK_PERIOD", "1m")
	v.SetDefault("POSTGRES_CONNECT_TIMEOUT", "10s")
	v.SetDefault("REDIS_PASSWORD", "")
	v.SetDefault("AUTH_DISABLED", false)
	v.SetDefault("DEV_USER_EMAIL", "dev@local.dev")
	v.SetDefault("DEV_USER_ROLE", "owner")
	v.SetDefault("AUTH_SECRETS_MASTER_KEY", "")
	v.SetDefault("OIDC_ISSUER", "")
	v.SetDefault("OIDC_AUDIENCE", "")
	v.SetDefault("CORS_ALLOW_ORIGINS", "http://localhost:5173")
	v.SetDefault("RATE_LIMIT_EVAL", 500)
	v.SetDefault("RATE_LIMIT_ADMIN", 60)
	v.SetDefault("LOG_LEVEL", "info")
	v.SetDefault("LOG_FORMAT", "text")
	v.SetDefault("SERVER_SWAGGER_UI", false)
}

func parseOrigins(v *viper.Viper) []string {
	return splitCSV(v.GetString("CORS_ALLOW_ORIGINS"))
}

func splitCSV(value string) []string {
	if strings.TrimSpace(value) == "" {
		return nil
	}

	rawParts := strings.Split(value, ",")
	parts := make([]string, 0, len(rawParts))
	for _, part := range rawParts {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			continue
		}
		parts = append(parts, trimmed)
	}

	return parts
}

// Load gives exported variables precedence over an optional dotenv file and defaults.
func Load(envFile string) (*Config, error) {
	v := viper.New()
	v.SetEnvKeyReplacer(strings.NewReplacer(".", "_"))
	v.AutomaticEnv()
	setDefaults(v)
	if envFile != "" {
		v.SetConfigFile(envFile)
		v.SetConfigType("env")
		if err := v.ReadInConfig(); err != nil {
			// A dotenv parser error may contain the line and its secret value.
			return nil, fmt.Errorf("cannot read or parse env file %q", envFile)
		}
	}

	cfg := &Config{
		Server: ServerConfig{
			Host:           strings.TrimSpace(v.GetString("SERVER_HOST")),
			SwaggerUI:      v.GetBool("SERVER_SWAGGER_UI"),
			TrustedProxies: splitCSV(v.GetString("SERVER_TRUSTED_PROXIES")),
		},
		Postgres: PostgresConfig{
			DatabaseURL: v.GetString("DATABASE_URL"),
		},
		Redis: RedisConfig{
			URI:           v.GetString("REDIS_URI"),
			RedisPassword: v.GetString("REDIS_PASSWORD"),
		},
		Auth: AuthConfig{
			Disabled:         v.GetBool("AUTH_DISABLED"),
			DevUserEmail:     v.GetString("DEV_USER_EMAIL"),
			DevUserRole:      v.GetString("DEV_USER_ROLE"),
			SecretsMasterKey: v.GetString("AUTH_SECRETS_MASTER_KEY"),
		},
		OIDC: OIDCConfig{
			Issuer:   strings.TrimSpace(v.GetString("OIDC_ISSUER")),
			Audience: strings.TrimSpace(v.GetString("OIDC_AUDIENCE")),
		},
		CORS: CORSConfig{
			AllowOrigins: parseOrigins(v),
		},
		Log: LogConfig{
			Level:  strings.ToLower(strings.TrimSpace(v.GetString("LOG_LEVEL"))),
			Format: strings.ToLower(strings.TrimSpace(v.GetString("LOG_FORMAT"))),
		},
	}

	if err := cfg.loadLimits(v); err != nil {
		return nil, err
	}
	if !cfg.Auth.Disabled {
		if err := cfg.OIDC.validate(); err != nil {
			return nil, err
		}
	}
	if cfg.Auth.Disabled && !member.Role(cfg.Auth.DevUserRole).Valid() {
		return nil, fmt.Errorf("invalid DEV_USER_ROLE")
	}

	var err error
	cfg.CORS.AllowOrigins, err = securitypolicy.NormalizeOrigins(cfg.CORS.AllowOrigins)
	if err != nil {
		return nil, fmt.Errorf("CORS_ALLOW_ORIGINS must contain comma-separated origins without credentials, paths, queries or fragments")
	}

	if err := cfg.Server.validateAddresses(); err != nil {
		return nil, err
	}

	return cfg, nil
}

// Viper's typed getters return zero on malformed input. Port zero silently
// selects an ephemeral port, and a zero shutdown timeout discards in-flight work.
func (cfg *Config) loadLimits(v *viper.Viper) error {
	for key, dst := range map[string]*time.Duration{
		"SERVER_SHUTDOWN_TIMEOUT":     &cfg.Server.ShutdownTimeout,
		"POSTGRES_MAX_CONN_LIFETIME":  &cfg.Postgres.MaxConnLifetime,
		"POSTGRES_MAX_CONN_IDLE_TIME": &cfg.Postgres.MaxConnIdleTime,
		"POSTGRES_HEALTHCHECK_PERIOD": &cfg.Postgres.HealthcheckPeriod,
		"POSTGRES_CONNECT_TIMEOUT":    &cfg.Postgres.ConnectTimeout,
	} {
		value, err := time.ParseDuration(v.GetString(key))
		if err != nil || value <= 0 {
			return fmt.Errorf("%s must be a positive duration", key)
		}
		*dst = value
	}
	for key, dst := range map[string]*int{
		"SERVER_PORT":      &cfg.Server.Port,
		"RATE_LIMIT_EVAL":  &cfg.RateLimit.EvalPerSecond,
		"RATE_LIMIT_ADMIN": &cfg.RateLimit.AdminPerSecond,
	} {
		value, err := strconv.Atoi(v.GetString(key))
		if err != nil || value <= 0 {
			return fmt.Errorf("%s must be a positive integer", key)
		}
		*dst = value
	}
	if cfg.Server.Port > 65535 {
		return fmt.Errorf("SERVER_PORT must be between 1 and 65535")
	}
	maxConns, err := strconv.ParseInt(v.GetString("POSTGRES_MAX_CONNS"), 10, 32)
	if err != nil || maxConns < 1 {
		return fmt.Errorf("POSTGRES_MAX_CONNS must be a positive integer")
	}
	v.SetDefault("POSTGRES_MIN_CONNS", min(2, maxConns))
	minConns, err := strconv.ParseInt(v.GetString("POSTGRES_MIN_CONNS"), 10, 32)
	if err != nil || minConns < 0 || min(minConns, 100) > min(maxConns, 100) {
		return fmt.Errorf("POSTGRES_MIN_CONNS must be between 0 and POSTGRES_MAX_CONNS")
	}
	cfg.Postgres.MaxConns = int32(min(maxConns, 100))
	cfg.Postgres.MinConns = int32(min(minConns, 100))
	return nil
}

func (cfg OIDCConfig) validate() error {
	if cfg.Issuer == "" && cfg.Audience == "" {
		return nil
	}
	issuer, err := url.Parse(cfg.Issuer)
	if err != nil || issuer.Hostname() == "" || issuer.User != nil || (issuer.Scheme != "https" && issuer.Scheme != "http") || issuer.RawQuery != "" || issuer.Fragment != "" {
		return fmt.Errorf("OIDC_ISSUER must be an HTTP(S) issuer URL without credentials, query or fragment")
	}
	if cfg.Audience == "" {
		return fmt.Errorf("OIDC_AUDIENCE is required when OIDC_ISSUER is set")
	}
	return nil
}

func (s ServerConfig) validateAddresses() error {
	if s.Host != "" && net.ParseIP(s.Host) == nil {
		return fmt.Errorf("SERVER_HOST must be an IP address")
	}
	for _, address := range s.TrustedProxies {
		if net.ParseIP(address) == nil {
			if _, _, err := net.ParseCIDR(address); err != nil {
				return fmt.Errorf("SERVER_TRUSTED_PROXIES must contain comma-separated IP addresses or CIDR ranges")
			}
		}
	}
	return nil
}

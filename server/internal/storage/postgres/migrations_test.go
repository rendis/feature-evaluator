package postgres

import (
	"context"
	"testing"
	"time"
)

func TestConcurrentMigrationsFromEmptyDatabase(t *testing.T) {
	first := newEmptyIntegrationClient(t)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	second, err := NewClient(ctx, Config{
		DatabaseURL: first.pool.Config().ConnString(),
		MaxConns:    1,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()

	start := make(chan struct{})
	results := make(chan error, 2)
	for _, client := range []*Client{first, second} {
		go func() {
			<-start
			results <- RunMigrations(ctx, client)
		}()
	}
	close(start)
	for range 2 {
		if err := <-results; err != nil {
			t.Errorf("concurrent startup failed: %v", err)
		}
	}
	files, err := migrationFS.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := first.pool.QueryRow(ctx, "SELECT count(*) FROM schema_migrations").Scan(&count); err != nil || count != len(files) {
		t.Fatalf("expected %d migrations, recorded %d: %v", len(files), count, err)
	}
}

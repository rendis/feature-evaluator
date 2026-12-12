package postgres

import (
	"context"
	"embed"
	"fmt"
	"log/slog"
)

//go:embed migrations/*.sql
var migrationFS embed.FS

// RunMigrations applies embedded SQL migrations in filename order.
func RunMigrations(ctx context.Context, client *Client) error {
	entries, err := migrationFS.ReadDir("migrations")
	if err != nil {
		return fmt.Errorf("read migrations: %w", err)
	}

	applied := make([]string, 0, len(entries))
	err = client.WithinTx(ctx, func(txCtx context.Context) error {
		db := client.db(txCtx)
		if err := lockMigrations(txCtx, db); err != nil {
			return err
		}

		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			file := entry.Name()
			var exists bool
			if err := db.QueryRow(txCtx, `SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE filename = $1)`, file).Scan(&exists); err != nil {
				return fmt.Errorf("check migration %s: %w", file, err)
			}
			if exists {
				continue
			}
			if err := applyMigration(txCtx, db, file); err != nil {
				return err
			}
			applied = append(applied, file)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, file := range applied {
		slog.Info("applied PostgreSQL migration", "file", file)
	}
	return nil
}

func applyMigration(ctx context.Context, db dbExecutor, file string) error {
	content, err := migrationFS.ReadFile("migrations/" + file)
	if err != nil {
		return fmt.Errorf("read migration %s: %w", file, err)
	}
	if _, err := db.Exec(ctx, string(content)); err != nil {
		return fmt.Errorf("exec migration %s: %w", file, err)
	}
	if _, err := db.Exec(ctx, `INSERT INTO schema_migrations (filename) VALUES ($1)`, file); err != nil {
		return fmt.Errorf("record migration %s: %w", file, err)
	}
	return nil
}

func lockMigrations(ctx context.Context, db dbExecutor) error {
	// Serialize bootstrap as well as migration checks across replicas.
	// PostgreSQL releases the lock automatically on commit or rollback.
	if _, err := db.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('feature-evaluator:schema_migrations'))`); err != nil {
		return fmt.Errorf("lock migrations: %w", err)
	}
	if _, err := db.Exec(ctx, `
			CREATE TABLE IF NOT EXISTS schema_migrations (
				filename TEXT PRIMARY KEY,
				applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
			)
		`); err != nil {
		return fmt.Errorf("ensure schema_migrations: %w", err)
	}
	return nil
}

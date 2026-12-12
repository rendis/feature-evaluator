package externalapi

import "context"

// Repository defines persistence for reusable external APIs.
type Repository interface {
	Create(ctx context.Context, api *ExternalAPI) error
	GetByKey(ctx context.Context, key string) (*ExternalAPI, error)
	// Update checks identity and version and preserves all rule references atomically.
	// Delete must likewise reject referenced APIs, including concurrent rule writes.
	Update(ctx context.Context, currentKey string, api *ExternalAPI) error
	Delete(ctx context.Context, key string) error
	List(ctx context.Context) ([]ExternalAPI, error)
}

// SecretCipher encrypts and decrypts external API secrets.
type SecretCipher interface {
	EncryptMap(payload map[string]string, aad string) (string, error)
	DecryptMap(ciphertext string, aad string) (map[string]string, error)
}

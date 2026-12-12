package authprofile

import "context"

// Repository defines persistence for auth profiles.
type Repository interface {
	Create(ctx context.Context, profile *Profile) error
	GetByKey(ctx context.Context, key string) (*Profile, error)
	GetByID(ctx context.Context, id string) (*Profile, error)
	// Update matches the loaded identity and version, then assigns the next version.
	Update(ctx context.Context, currentKey string, profile *Profile) error
	Delete(ctx context.Context, key string) error
	List(ctx context.Context) ([]Profile, error)
}

// SecretCipher encrypts and decrypts auth profile secrets.
type SecretCipher interface {
	EncryptMap(payload map[string]string, aad string) (string, error)
	DecryptMap(ciphertext string, aad string) (map[string]string, error)
}

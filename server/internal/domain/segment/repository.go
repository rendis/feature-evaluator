package segment

import (
	"context"
	"time"
)

// ListParams holds parameters for listing segments.
type ListParams struct {
	Search   string
	Page     int
	PageSize int
}

// ListResult holds a paginated list of segments.
type ListResult struct {
	Data       []Segment
	Total      int64
	Page       int
	PageSize   int
	TotalPages int
}

// RecordListParams holds parameters for listing the active segment dataset.
type RecordListParams struct {
	SegmentKey string
	Query      string
	Page       int
	PageSize   int
}

// RecordListResult holds a paginated list of segment records.
type RecordListResult struct {
	Data       []Record
	Total      int64
	Page       int
	PageSize   int
	TotalPages int
}

// Repository defines the persistence interface for segments.
type Repository interface {
	Create(ctx context.Context, seg *Segment) error
	GetByKey(ctx context.Context, key string) (*Segment, error)
	Update(ctx context.Context, seg *Segment, expected *time.Time) error
	UpdateDataset(ctx context.Context, seg *Segment, expected *time.Time) error
	Delete(ctx context.Context, key string, expected *time.Time) error
	List(ctx context.Context, params ListParams) (*ListResult, error)
}

// RecordRepository defines the persistence interface for segment records.
type RecordRepository interface {
	// ListRecords reads the active version, total and page in one snapshot.
	ListRecords(ctx context.Context, params RecordListParams) (*RecordListResult, error)
	// GetRecordByKey resolves the record and its active version together.
	GetRecordByKey(ctx context.Context, segmentKey, recordKey string) (*Record, error)
	InsertMany(ctx context.Context, records []Record) error
	DeleteAllBySegmentExceptVersion(ctx context.Context, segmentKey, datasetVersion string) (int64, error)
	// ExistsRecordKey returns membership and the version checked, even for a negative result.
	ExistsRecordKey(ctx context.Context, segmentKey, recordKey string) (bool, string, error)
}

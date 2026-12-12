package pack

import (
	"context"
	"maps"
	"slices"
	"strings"
)

// ListItem includes the number of distinct features, including enabled parents.
type ListItem struct {
	Pack
	ResolvedFeatureCount int
}

// ListResult contains the matching packs on a single page.
type ListResult struct {
	Data                              []ListItem
	Page, PageSize, Total, TotalPages int
}

// ActivationListResult contains matching activations and their page metadata.
type ActivationListResult struct {
	Data                       []Activation
	Total                      int64
	Page, PageSize, TotalPages int
}

// PageBounds keeps requests without paging parameters unbounded for existing clients.
func PageBounds(page, pageSize, total int) (int, int) {
	if page == 0 && pageSize == 0 {
		pageSize = total
	} else if pageSize > 100 {
		pageSize = 20
	}
	if pageSize < 1 {
		pageSize = 20
	}
	return max(1, page), pageSize
}

// ListPage filters after indexing the complete workspace, so a parent outside
// the requested page or search result still contributes its features.
func (s *Service) ListPage(ctx context.Context, search string, page, pageSize int) (*ListResult, error) {
	all, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	index := indexPacks(all)
	search = strings.ToLower(strings.TrimSpace(search))
	matches := make([]*Pack, 0, len(all))
	for i := range all {
		p := &all[i]
		if search == "" || strings.Contains(strings.ToLower(p.Key), search) || strings.Contains(strings.ToLower(p.Name), search) {
			matches = append(matches, p)
		}
	}
	page, pageSize = PageBounds(page, pageSize, len(matches))
	result := &ListResult{
		Page: page, PageSize: pageSize, Total: len(matches), TotalPages: (len(matches) + pageSize - 1) / pageSize,
	}
	if page > result.TotalPages {
		return result, nil
	}
	start := (page - 1) * pageSize
	end := min(start+pageSize, len(matches))
	result.Data = make([]ListItem, 0, end-start)
	for _, p := range matches[start:end] {
		result.Data = append(result.Data, ListItem{Pack: *p, ResolvedFeatureCount: len(index.featureKeys(p))})
	}
	return result, nil
}

// InheritedFeatureKeys lists the extra features provided by enabled parents.
// They are read-only in the pack editor and must never become direct associations on save.
func (s *Service) InheritedFeatureKeys(ctx context.Context, p *Pack) ([]string, error) {
	if len(p.InheritsFrom) == 0 {
		return nil, nil
	}
	all, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	keys := indexPacks(all).featureKeys(p)
	for _, key := range p.FeatureKeys {
		delete(keys, key)
	}
	return slices.Sorted(maps.Keys(keys)), nil
}

type packIndex map[string]*Pack

func indexPacks(packs []Pack) packIndex {
	index := make(packIndex, len(packs))
	for i := range packs {
		index[packs[i].Key] = &packs[i]
	}
	return index
}

func (index packIndex) featureKeys(p *Pack) map[string]struct{} {
	seen := make(map[string]bool)
	keys := make(map[string]struct{})
	var visit func(*Pack)
	visit = func(current *Pack) {
		if seen[current.Key] {
			return
		}
		seen[current.Key] = true
		for _, key := range current.FeatureKeys {
			keys[key] = struct{}{}
		}
		for _, key := range current.InheritsFrom {
			if parent := index[key]; parent != nil && parent.Enabled {
				visit(parent)
			}
		}
	}
	visit(p)
	return keys
}

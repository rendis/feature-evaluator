package external

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
)

const redacted = "[redacted]"

type outboundError struct {
	message string
	cause   error
}

func (e outboundError) Error() string { return e.message }
func (e outboundError) Unwrap() error { return e.cause }

func safeHTTPError(operation string, err error) error {
	switch {
	case errors.Is(err, context.Canceled):
		operation += ": " + context.Canceled.Error()
	case errors.Is(err, context.DeadlineExceeded):
		operation += ": " + context.DeadlineExceeded.Error()
	}
	// Transport errors can embed the full URL, including request parameters.
	return outboundError{message: operation, cause: err}
}

type previewRedactor struct {
	replacer *strings.Replacer
}

func newPreviewRedactor(secrets map[string]string) previewRedactor {
	if len(secrets) == 0 {
		return previewRedactor{}
	}
	forms := make([]string, 0, len(secrets))
	for _, value := range secrets {
		if value == "" {
			continue
		}
		jsonString, _ := json.Marshal(value)
		forms = append(forms, value, url.QueryEscape(value), url.PathEscape(value), string(jsonString[1:len(jsonString)-1]))
	}
	slices.SortFunc(forms, func(a, b string) int { return cmp.Compare(len(b), len(a)) })
	pairs := make([]string, 0, len(forms)*2)
	for _, form := range forms {
		pairs = append(pairs, form, redacted)
	}
	return previewRedactor{replacer: strings.NewReplacer(pairs...)}
}

func (r previewRedactor) text(value string) string {
	if r.replacer == nil {
		return value
	}
	return r.replacer.Replace(value)
}

func (r previewRedactor) err(err error) error {
	message := r.text(err.Error())
	if message == err.Error() {
		return err
	}
	return outboundError{message: message, cause: err}
}

func (r previewRedactor) headers(headers map[string]string) map[string]string {
	result := make(map[string]string, len(headers))
	for key, value := range headers {
		switch strings.ToLower(key) {
		case "authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key":
			value = redacted
		default:
			value = r.text(value)
		}
		result[r.text(key)] = value
	}
	return result
}

func (r previewRedactor) body(value any) any {
	if value == nil || r.replacer == nil {
		return value
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	return requestBodyPreview([]byte(r.text(string(data))))
}

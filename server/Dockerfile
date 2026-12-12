FROM golang:1.26.12-alpine AS builder

RUN apk add --no-cache git ca-certificates

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /server ./cmd/server

FROM alpine:3.24

RUN apk add --no-cache ca-certificates tzdata

RUN adduser -D -g '' appuser
USER appuser

COPY --from=builder /server /server

EXPOSE 8080

ENTRYPOINT ["/server"]

# 多階段建置：純 Go 單體（modernc.org/sqlite，無 CGO），產出極簡 scratch 映像。
FROM docker.io/library/golang:1-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=auto
COPY go.mod go.sum ./
RUN go mod download
COPY *.go *.md ./
COPY gis ./gis
COPY seed ./seed
RUN go build -trimpath -ldflags="-s -w" -o /rivereye .

FROM docker.io/library/alpine:3.21 AS certs

FROM scratch
COPY --from=certs /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /rivereye /rivereye
COPY public /public
VOLUME ["/data"]
ENV BIND=0.0.0.0 PORT=8472 DATA_DIR=/data
EXPOSE 8472
ENTRYPOINT ["/rivereye"]

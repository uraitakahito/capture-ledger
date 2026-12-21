$version: "2"

namespace dev.captureledger

/// ページの実行経緯とログを取得します。記録が無い場合は reason を確認してください。
@tags(["トレース"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/pages/{page}/trace", code: 200)
operation GetPageTrace {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9]{1,18}$")
        page: String
    }

    output := {
        @required
        page: GetPageTracePage

        @required
        @nullable
        archive: GetPageTraceArchive

        @required
        @nullable
        capture: GetPageTraceCapture

        @required
        @nullable
        log: GetPageLogLog

        @required
        @nullable
        trace: GetPageTraceTrace

        @required
        @nullable
        reason: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        UpstreamFailure
    ]
}

/// 失敗時の WebP を Base64 で符号化した JSON として取得します。
@tags(["トレース"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/pages/{page}/trace/failure-screenshot", code: 200)
operation GetFailureScreenshot {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9]{1,18}$")
        page: String
    }

    output := {
        @required
        contentType: String

        @required
        base64: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        UpstreamFailure
    ]
}

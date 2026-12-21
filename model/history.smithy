$version: "2"

namespace dev.captureledger

/// 指定 URL の取り込み履歴を読みます。続きは next を before に渡します。
@tags(["履歴"])
@readonly
@http(method: "GET", uri: "/api/history", code: 200)
operation GetHistory {
    input := {
        @required
        @httpQuery("url")
        @length(min: 1)
        url: String

        @httpQuery("before")
        @documentation("RFC 3339 形式の日時。")
        before: String
    }

    output := {
        @required
        url: String

        @required
        archives: GetHistoryArchives

        @required
        @nullable
        next: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 指定した取り込みと since の取り込みを比較します。
@tags(["履歴"])
@readonly
@http(method: "GET", uri: "/api/archives/{id}/changes", code: 200)
operation CompareArchives {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpQuery("since")
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        since: String
    }

    output := {
        @required
        url: String

        @required
        state: String

        @required
        @nullable
        reason: String

        @required
        @nullable
        sameBy: String

        @required
        added: Double

        @required
        removed: Double

        @required
        hunks: GetCrawlChangesPagesItemHunks

        @required
        @nullable
        recipeDiffers: Boolean

        @required
        stageDiffers: Boolean

        @required
        before: CompareArchivesBefore

        @required
        after: CompareArchivesBefore

        @required
        @nullable
        summary: GetCrawlChangesSummary

        @required
        @nullable
        significance: String

        @required
        @nullable
        headline: String

        @required
        quotes: GetCrawlChangesPagesItemQuotes
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Unprocessable
        UpstreamFailure
    ]
}

/// Claude で差分を要約します。同じ比較の保存済みの結果を再利用した場合は reused が真です。Claude の設定が必要です。
@tags(["履歴"])
@http(method: "POST", uri: "/api/archives/{id}/changes/summary", code: 200)
operation SummarizeChanges {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        since: String
    }

    output := {
        @required
        reused: Boolean

        @required
        url: String

        @required
        state: String

        @required
        @nullable
        reason: String

        @required
        @nullable
        sameBy: String

        @required
        added: Double

        @required
        removed: Double

        @required
        hunks: GetCrawlChangesPagesItemHunks

        @required
        @nullable
        recipeDiffers: Boolean

        @required
        stageDiffers: Boolean

        @required
        before: CompareArchivesBefore

        @required
        after: CompareArchivesBefore

        @required
        @nullable
        summary: GetCrawlChangesSummary

        @required
        @nullable
        significance: String

        @required
        @nullable
        headline: String

        @required
        quotes: GetCrawlChangesPagesItemQuotes
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Unprocessable
        BudgetExceeded
        UpstreamFailure
    ]
}

$version: "2"

namespace dev.captureledger

/// 定期実行の差分を新しい順に最大50件返します。before で前の回へ進みます。
@tags(["差分"])
@readonly
@http(method: "GET", uri: "/api/changes", code: 200)
operation ListChanges {
    input := {
        @httpQuery("before")
        @documentation("RFC 3339 形式の日時。")
        before: String
    }

    output := {
        @required
        runs: ListChangesRuns
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 指定した回のページ別の差分と要約を取得します。
@tags(["差分"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/changes", code: 200)
operation GetCrawlChanges {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        @nullable
        summary: GetCrawlChangesSummary

        @required
        pages: GetCrawlChangesPages

        @required
        unchanged: GetCrawlChangesUnchanged

        @required
        crawlId: String

        @required
        scheduleId: String

        @required
        @nullable
        scheduleName: String

        @required
        startedAt: String

        @required
        @nullable
        scheduledFor: String

        @required
        @nullable
        prev: ListChangesRunsItemPrev

        @required
        state: String

        @required
        pagesCompared: Double

        @required
        pagesChanged: Double

        @required
        @nullable
        significance: String

        @required
        @nullable
        headline: String

        @required
        @nullable
        error: String

        @required
        restricted: Boolean
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

$version: "2"

namespace dev.captureledger

/// 未登録のページを索引に追加します。部分的な失敗は failed で確認できます。
@tags(["検索"])
@http(method: "POST", uri: "/api/crawls/{id}/index", code: 202)
operation IndexCrawl {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        pending: Double

        @required
        indexed: Double

        @required
        failed: Double

        @required
        pages: Double
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Unavailable
    ]
}

/// 閲覧できる取り込みの本文を検索します。クロールとアーカイブで対象を絞れます。
@tags(["検索"])
@readonly
@http(method: "GET", uri: "/api/search", code: 200)
operation Search {
    input := {
        @required
        @httpQuery("q")
        @length(min: 1)
        q: String

        @httpQuery("crawlId")
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        crawlId: String

        @httpQuery("archiveId")
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        archiveId: String
    }

    output := {
        @required
        hits: SearchHits

        @required
        total: Double
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        Unavailable
    ]
}

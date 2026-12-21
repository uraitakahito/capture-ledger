$version: "2"

namespace dev.captureledger

/// 閲覧できるアーカイブの署名付き URL と有効秒数を返します。権限がない場合も404です。
@tags(["アーカイブ"])
@http(method: "POST", uri: "/api/archives/{id}/url", code: 200)
operation SignArchive {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        url: String

        @required
        expiresIn: Double
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 閲覧できるアーカイブを取得します。before は取り込み日時のカーソルです。
@tags(["アーカイブ"])
@readonly
@http(method: "GET", uri: "/api/archives", code: 200)
operation ListArchives {
    input := {
        @httpQuery("before")
        @documentation("RFC 3339 形式の日時。")
        before: String
    }

    output := {
        @required
        archives: ListArchivesArchives
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 指定した節目のスクリーンショットを WebP のバイト列で取得します。
@tags(["アーカイブ"])
@readonly
@http(method: "GET", uri: "/api/archives/{id}/screenshots/{stage}", code: 200)
operation GetScreenshot {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        stage: GetScreenshotStage
    }

    output := {
        @required
        @httpPayload
        image: WebP
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        UpstreamFailure
    ]
}

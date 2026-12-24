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

/// 閲覧できるアーカイブを新しい順に取得します。before は取り込み日時のカーソルです。url・since・until・complete の絞りと、続き（next・beforeId）は、クロールを頼める人だけが使えます。頼めない人が絞りか beforeId を渡すと、空の一覧を返します。続きは next の before と beforeId を渡します。
@tags(["アーカイブ"])
@readonly
@http(method: "GET", uri: "/api/archives", code: 200)
operation ListArchives {
    input := {
        @httpQuery("before")
        @documentation("RFC 3339 形式の日時。")
        before: String

        @httpQuery("beforeId")
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        @documentation("続きのカーソルの id。before と組で渡します（before より前か、同じ時刻でこの id より小さい行）。")
        beforeId: String

        @httpQuery("url")
        @length(min: 1, max: 2048)
        @documentation("撮った URL に含む字。大文字と小文字を区別しません。")
        url: String

        @httpQuery("since")
        @documentation("RFC 3339 形式の日時。撮った時刻がこの時刻か、より後の行。")
        since: String

        @httpQuery("until")
        @documentation("RFC 3339 形式の日時。撮った時刻がこの時刻より前の行。")
        until: String

        @httpQuery("complete")
        @documentation("完全か。yes・no・unknown（分からない）。")
        complete: ListArchivesComplete
    }

    output := {
        @required
        archives: ListArchivesArchives

        @required
        @nullable
        next: ListArchivesNext
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
    ]
}

/// 閲覧できるアーカイブ 1 本を、一覧の行と同じ形（archive）で取得します。権限がない場合も404です。
@tags(["アーカイブ"])
@readonly
@http(method: "GET", uri: "/api/archives/{id}", code: 200)
operation GetArchive {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        archive: ListArchivesArchivesItem
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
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

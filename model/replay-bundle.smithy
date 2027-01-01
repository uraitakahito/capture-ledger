$version: "2"

namespace dev.captureledger

/// クロールしたページをまとめて再生するためのリプレイバンドルを作ります。
@tags(["再生"])
@http(method: "POST", uri: "/api/crawls/{id}/replay-bundle", code: 200)
operation CreateReplayBundle {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @range(min: 0)
        depth: Long
    }

    output := {
        @required
        @nullable
        rev: Double

        @required
        pages: Double

        @required
        members: Double

        @required
        skipped: Double

        @required
        failed: Double

        @required
        @nullable
        error: String

        @required
        signed: Boolean

        @required
        @nullable
        signError: String

        @required
        @nullable
        digestKey: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// クロールのリプレイバンドルの 1 つのバージョンを、1 つの WACZ（元の WACZ をバイトのまま包んだ無圧縮の zip。datapackage の profile は multi-wacz-package）にして流します。外は署名しません。中の WACZ の署名はバイトのまま効き、リプレイバンドルの replay.json・pages.json・replay-digest.json も中に入ります。入る WACZ の全部に閲覧権限のある人だけが使えます（1 本でも閲覧権限がなければ 404）。
@tags(["再生"])
@readonly
@http(method: "GET", uri: "/api/crawls/{id}/replay-bundle/wacz", code: 200)
operation GetReplayBundleWacz {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        /// リプレイバンドルのバージョン。省けば capture-ledger が今指すバージョン。
        @httpQuery("rev")
        @range(min: 1)
        rev: Long
    }

    output := {
        @required
        @httpPayload
        wacz: PackedWacz

        /// 落とす file の名（`crawl-<id>-r<バージョン>.multi.wacz`）。
        @required
        @httpHeader("Content-Disposition")
        contentDisposition: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        TooLarge
        UpstreamFailure
        Unavailable
    ]
}

/// リプレイバンドルを包んだ 1 つの WACZ。
@mediaType("application/wacz+zip")
blob PackedWacz

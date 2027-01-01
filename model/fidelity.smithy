$version: "2"

namespace dev.captureledger

/// アーカイブ 1 本の、再生の確かめの結果を取得します。確かめない配備と、決めた時刻より前に撮った物、頼んだ記録の無い物では fidelity が null です。権限がない場合も404です。
@tags(["再生の確かめ"])
@readonly
@http(method: "GET", uri: "/api/archives/{id}/fidelity", code: 200)
operation GetFidelity {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        @nullable
        fidelity: FidelityDetail
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 再生の確かめで比べた絵を WebP のバイト列で取得します。attempt は GetFidelity の attemptId です。
@tags(["再生の確かめ"])
@readonly
@http(method: "GET", uri: "/api/archives/{id}/fidelity/{attempt}/images/{kind}", code: 200)
operation GetFidelityImage {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String

        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        attempt: String

        @required
        @httpLabel
        @documentation("capture は撮った時の絵、replay は再生した絵、diff は差の絵。")
        kind: FidelityPicture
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

/// 再生の確かめが動いているかと、待ちと失敗の数を取得します。クロールを開始できる利用者だけが使え、ほかは404です。
@tags(["再生の確かめ"])
@readonly
@http(method: "GET", uri: "/api/fidelity/status", code: 200)
operation GetFidelityStatus {
    output := {
        @documentation("この配備が再生を確かめるか。false なら、ほかの欄は null か 0。")
        @required
        enabled: Boolean

        @documentation("この時刻から後に撮った物を確かめる。")
        @required
        @nullable
        since: String

        @documentation("今の確かめのバージョン。まだ 1 度も聞けていなければ null。")
        @required
        @nullable
        version: FidelityVersion

        @documentation("最後に聞いた時、capture-fidelity が答えたか。まだ聞いていなければ null。")
        @required
        @nullable
        reachable: Boolean

        @documentation("最後に聞いた時、capture-fidelity が Chromium に届いていたか。")
        @required
        @nullable
        chromium: Boolean

        @required
        @nullable
        lastRound: FidelityRound

        @documentation("今のバージョンで、まだ判定の無いアーカイブの数。")
        @required
        waiting: Double

        @documentation("今のバージョンで、判定を出せなかったアーカイブの数。")
        @required
        failed: Double
    }

    errors: [
        Unauthorized
        Forbidden
        NotFound
    ]
}

/// waiting はまだ判定が無い、done は判定が出た、failed は判定を出せなかった。
enum FidelityState {
    WAITING = "waiting"
    DONE = "done"
    FAILED = "failed"
}

/// same は撮った時と同じ見た目、differs は違う、undetermined は判じられない。
enum FidelityVerdict {
    SAME = "same"
    DIFFERS = "differs"
    UNDETERMINED = "undetermined"
}

enum FidelityPicture {
    CAPTURE = "capture"
    REPLAY = "replay"
    DIFF = "diff"
}

list FidelityPictures {
    member: FidelityPicture
}

structure FidelitySummary {
    @required
    state: FidelityState

    @documentation("done の時だけ値を持つ。")
    @required
    @nullable
    verdict: FidelityVerdict
}

structure FidelityVersion {
    @documentation("ビューア (capture-player) のタグ。")
    @required
    viewer: String

    @documentation("判定の決まりのバージョン。")
    @required
    judge: Double
}

structure FidelityRound {
    @required
    at: String

    @required
    checked: Double

    @required
    failed: Double

    @documentation("待ちを残して周を終えた訳の語。無ければ null。")
    @required
    @nullable
    stopped: String
}

structure FidelityDetail {
    @required
    state: FidelityState

    @documentation("今の確かめのバージョンの結果か。false なら前のバージョンの結果で、確かめ直しを待っている。")
    @required
    current: Boolean

    @required
    @nullable
    version: FidelityVersion

    @documentation("絵を取得する時に渡す試行の id。waiting の間は null。")
    @required
    @nullable
    attemptId: String

    @documentation("落ちた回数。")
    @required
    attempts: Double

    @documentation("最後に落ちたか譲った訳の語。")
    @required
    @nullable
    error: String

    @required
    @nullable
    verdict: FidelityVerdict

    @documentation("same のほかの判定の、訳の語。")
    @required
    @nullable
    reason: String

    @required
    @nullable
    differentPixels: Double

    @documentation("比べられた広さの割合 (0〜1)。")
    @required
    @nullable
    comparedRatio: Double

    @documentation("比べた所の内で、違った割合 (0〜1)。")
    @required
    @nullable
    differentRatio: Double

    @documentation("再生で誤りになった要求の数。")
    @required
    @nullable
    failedRequests: Double

    @documentation("capture-fidelity の答えの残り (判定の線・再生の様子・要求の一覧など)。中身は確かめのバージョンで変わる。")
    @required
    @nullable
    details: Document

    @required
    @nullable
    checkedAt: String

    @documentation("取得できる絵。")
    @required
    pictures: FidelityPictures
}

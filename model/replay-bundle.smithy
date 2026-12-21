$version: "2"

namespace dev.captureledger

/// クロールしたページをまとめて再生するための合本を作ります。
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

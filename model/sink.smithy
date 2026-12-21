$version: "2"

namespace dev.captureledger

/// 内部連携用。受け取り先を設定した環境で、クロール専用の Bearer トークンを使い成果物をそのまま送ります。
@tags(["内部連携"])
@idempotent
@http(method: "PUT", uri: "/api/sink/{crawlId}/{filename}", code: 200)
operation UploadArtifact {
    input := {
        @required
        @httpLabel
        crawlId: String

        @required
        @httpLabel
        filename: String

        @required
        @httpPayload
        artifact: Blob
    }

    output := {
        @required
        location: String
    }

    errors: [
        Unauthorized
        BadRequest
        NotFound
        TooLarge
    ]
}

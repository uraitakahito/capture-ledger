$version: "2"

namespace dev.captureledger

list Strings {
    member: String
}

/// 呼び出し元を認証できませんでした。
@error("client")
@httpError(401)
structure Unauthorized {
    @required
    error: String
}

/// 権限または機械のトークンの scope が足りません。
@error("client")
@httpError(403)
structure Forbidden {
    @required
    error: String

    scope: String
}

/// JSON で明示的な null も返す項目。OpenAPI の生成時に反映する。
@trait(selector: "structure > member")
structure nullable {}

structure EmptyObject {}

@length(min: 1)
string NonEmptyString

list SeedUrls {
    member: NonEmptyString
}

@suppress(["PatternTrait"])
@pattern("^(follow|capture|skip):")
@length(max: 2056)
string RuleQuery

list RuleQueries {
    member: RuleQuery
}

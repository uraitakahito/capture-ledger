$version: "2"

namespace dev.captureledger

/// 閲覧できる組織の robots.txt 例外と直近24時間の使用数を取得します。
@tags(["robots.txt の例外"])
@readonly
@http(method: "GET", uri: "/api/robots-exemptions", code: 200)
operation ListExemptions {
    output := {
        @required
        exemptions: ListExemptionsExemptions
    }

    errors: [
        Unauthorized
        Forbidden
        Unavailable
    ]
}

/// 組織の robots.txt 例外を登録します。人の JWT と編集権限が必要です。
@tags(["robots.txt の例外"])
@http(method: "POST", uri: "/api/robots-exemptions", code: 201)
operation CreateExemption {
    input := {
        @required
        orgId: String

        @required
        host: String

        pathPattern: String

        @required
        scope: CreateExemptionScope

        appliesTo: CreateExemptionAppliesTo

        @required
        userAgent: String

        @required
        reason: String

        @required
        expiresAt: String

        dailyLimit: Long

        linkLimit: Long
    }

    output := {
        @required
        id: String

        @required
        orgId: String

        @required
        host: String

        @required
        pathPattern: String

        @required
        scope: String

        @required
        appliesTo: String

        @required
        userAgent: String

        @required
        reason: String

        @required
        dailyLimit: Double

        @required
        linkLimit: Double

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        expiresAt: String

        @required
        @nullable
        revokedAt: String

        @required
        @nullable
        revokedBy: String

        @required
        @nullable
        revokedByName: String

        @required
        state: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        Conflict
        Unavailable
    ]
}

/// 有効な例外を取り消します。取り消し済み、または期限切れの場合は409です。
@tags(["robots.txt の例外"])
@http(method: "POST", uri: "/api/robots-exemptions/{id}/revoke", code: 200)
operation RevokeExemption {
    input := {
        @required
        @httpLabel
        @pattern("^[1-9][0-9]{0,17}$")
        id: String
    }

    output := {
        @required
        id: String

        @required
        orgId: String

        @required
        host: String

        @required
        pathPattern: String

        @required
        scope: String

        @required
        appliesTo: String

        @required
        userAgent: String

        @required
        reason: String

        @required
        dailyLimit: Double

        @required
        linkLimit: Double

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        expiresAt: String

        @required
        @nullable
        revokedAt: String

        @required
        @nullable
        revokedBy: String

        @required
        @nullable
        revokedByName: String

        @required
        state: String
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Conflict
        Unavailable
    ]
}

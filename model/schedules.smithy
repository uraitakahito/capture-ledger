$version: "2"

namespace dev.captureledger

/// 名前、cron 式とクロール条件を指定して定期実行を登録します。
@tags(["定期実行"])
@http(method: "POST", uri: "/api/schedules", code: 201)
operation CreateSchedule {
    input := {
        @required
        @length(min: 1, max: 100)
        name: String

        @required
        @length(min: 1, max: 200)
        cron: String

        @required
        request: ScheduledCrawl
    }

    output := {
        @required
        id: String

        @required
        name: String

        @required
        orgId: String

        @required
        cron: String

        @required
        timezone: String

        @required
        enabled: Boolean

        @required
        health: String

        @required
        @nullable
        blockedBy: CreateScheduleBlockedBy

        @required
        nextRunAt: String

        @required
        @nullable
        runRequestedAt: String

        @required
        @nullable
        runRequestedBy: String

        @required
        @nullable
        runRequestedByName: String

        @required
        seeds: Strings

        @required
        maxDepth: Double

        @required
        maxPages: Double

        @required
        scripts: CreateScheduleScripts

        @required
        outdated: Boolean

        @required
        pinnedAt: String

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        recentRuns: CreateScheduleRecentRuns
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

/// 定期実行を一覧します。開始権限が無い場合は空の一覧です。
@tags(["定期実行"])
@readonly
@http(method: "GET", uri: "/api/schedules", code: 200)
operation ListSchedules {
    output := {
        @required
        schedules: ListSchedulesSchedules
    }

    errors: [
        Unauthorized
        Forbidden
    ]
}

/// 予定の設定と実行状況を取得します。
@tags(["定期実行"])
@readonly
@http(method: "GET", uri: "/api/schedules/{id}", code: 200)
operation GetSchedule {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        id: String

        @required
        name: String

        @required
        orgId: String

        @required
        cron: String

        @required
        timezone: String

        @required
        enabled: Boolean

        @required
        health: String

        @required
        @nullable
        blockedBy: CreateScheduleBlockedBy

        @required
        nextRunAt: String

        @required
        @nullable
        runRequestedAt: String

        @required
        @nullable
        runRequestedBy: String

        @required
        @nullable
        runRequestedByName: String

        @required
        seeds: Strings

        @required
        maxDepth: Double

        @required
        maxPages: Double

        @required
        scripts: CreateScheduleScripts

        @required
        outdated: Boolean

        @required
        pinnedAt: String

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        recentRuns: CreateScheduleRecentRuns
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 定期実行を一時停止します。
@tags(["定期実行"])
@http(method: "POST", uri: "/api/schedules/{id}/pause", code: 200)
operation PauseSchedule {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        id: String

        @required
        name: String

        @required
        orgId: String

        @required
        cron: String

        @required
        timezone: String

        @required
        enabled: Boolean

        @required
        health: String

        @required
        @nullable
        blockedBy: CreateScheduleBlockedBy

        @required
        nextRunAt: String

        @required
        @nullable
        runRequestedAt: String

        @required
        @nullable
        runRequestedBy: String

        @required
        @nullable
        runRequestedByName: String

        @required
        seeds: Strings

        @required
        maxDepth: Double

        @required
        maxPages: Double

        @required
        scripts: CreateScheduleScripts

        @required
        outdated: Boolean

        @required
        pinnedAt: String

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        recentRuns: CreateScheduleRecentRuns
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 停止中の定期実行を再開します。
@tags(["定期実行"])
@http(method: "POST", uri: "/api/schedules/{id}/resume", code: 200)
operation ResumeSchedule {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        id: String

        @required
        name: String

        @required
        orgId: String

        @required
        cron: String

        @required
        timezone: String

        @required
        enabled: Boolean

        @required
        health: String

        @required
        @nullable
        blockedBy: CreateScheduleBlockedBy

        @required
        nextRunAt: String

        @required
        @nullable
        runRequestedAt: String

        @required
        @nullable
        runRequestedBy: String

        @required
        @nullable
        runRequestedByName: String

        @required
        seeds: Strings

        @required
        maxDepth: Double

        @required
        maxPages: Double

        @required
        scripts: CreateScheduleScripts

        @required
        outdated: Boolean

        @required
        pinnedAt: String

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        recentRuns: CreateScheduleRecentRuns
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 次の予定時刻を待たずに実行を依頼します。
@tags(["定期実行"])
@http(method: "POST", uri: "/api/schedules/{id}/run", code: 202)
operation RunSchedule {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        id: String

        @required
        name: String

        @required
        orgId: String

        @required
        cron: String

        @required
        timezone: String

        @required
        enabled: Boolean

        @required
        health: String

        @required
        @nullable
        blockedBy: CreateScheduleBlockedBy

        @required
        nextRunAt: String

        @required
        @nullable
        runRequestedAt: String

        @required
        @nullable
        runRequestedBy: String

        @required
        @nullable
        runRequestedByName: String

        @required
        seeds: Strings

        @required
        maxDepth: Double

        @required
        maxPages: Double

        @required
        scripts: CreateScheduleScripts

        @required
        outdated: Boolean

        @required
        pinnedAt: String

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        recentRuns: CreateScheduleRecentRuns
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

/// 予定に固定した capture scriptsなどを現在の設定で解決し直します。
@tags(["定期実行"])
@http(method: "POST", uri: "/api/schedules/{id}/repin", code: 200)
operation RepinSchedule {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        id: String

        @required
        name: String

        @required
        orgId: String

        @required
        cron: String

        @required
        timezone: String

        @required
        enabled: Boolean

        @required
        health: String

        @required
        @nullable
        blockedBy: CreateScheduleBlockedBy

        @required
        nextRunAt: String

        @required
        @nullable
        runRequestedAt: String

        @required
        @nullable
        runRequestedBy: String

        @required
        @nullable
        runRequestedByName: String

        @required
        seeds: Strings

        @required
        maxDepth: Double

        @required
        maxPages: Double

        @required
        scripts: CreateScheduleScripts

        @required
        outdated: Boolean

        @required
        pinnedAt: String

        @required
        createdBy: String

        @required
        @nullable
        createdByName: String

        @required
        createdAt: String

        @required
        recentRuns: CreateScheduleRecentRuns
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
        Unavailable
    ]
}

/// 予定を論理削除します。
@tags(["定期実行"])
@http(method: "POST", uri: "/api/schedules/{id}/delete", code: 200)
operation DeleteSchedule {
    input := {
        @required
        @httpLabel
        @pattern("^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        id: String
    }

    output := {
        @required
        deleted: Boolean
    }

    errors: [
        Unauthorized
        Forbidden
        BadRequest
        NotFound
    ]
}

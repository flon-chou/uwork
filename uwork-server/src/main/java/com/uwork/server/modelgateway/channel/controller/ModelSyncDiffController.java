package com.uwork.server.modelgateway.channel.controller;

import com.uwork.server.common.SessionResolver;
import com.uwork.server.modelgateway.adapter.dto.StrictDtoFields;
import com.uwork.server.modelgateway.channel.service.ModelSyncSnapshotService;
import java.util.Set;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

@RestController
@RequestMapping("/api/v1/admin/model-sync-diffs")
public class ModelSyncDiffController {
    private final ModelSyncSnapshotService snapshots;
    private final SessionResolver sessions;

    public ModelSyncDiffController(ModelSyncSnapshotService snapshots, SessionResolver sessions) {
        this.snapshots = snapshots;
        this.sessions = sessions;
    }

    @PostMapping("/{id}/confirm")
    ObjectNode confirm(@PathVariable String id, @RequestBody JsonNode request,
            @RequestHeader("Authorization") String authorization) {
        StrictDtoFields.validate(request, Set.of("fields"));
        return snapshots.confirm(id, StrictDtoFields.stringList(request, "fields"),
                sessions.resolve(authorization).accountId());
    }
}

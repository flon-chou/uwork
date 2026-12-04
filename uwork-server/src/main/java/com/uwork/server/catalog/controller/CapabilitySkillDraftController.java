package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.SkillDraftService;
import com.uwork.server.common.SessionResolver;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

/**
 * 技能草稿端点（§3.17 skills/draft、import-zip、draft/files…、draft/revert、draft/publish；
 * operator 鉴权由拦截器收口，操作人取会话账号，不信任请求体）。
 */
@RestController
@RequestMapping("/api/v1/admin/capabilities")
public class CapabilitySkillDraftController {

    private final SkillDraftService drafts;
    private final SessionResolver sessionAuth;

    public CapabilitySkillDraftController(SkillDraftService drafts, SessionResolver sessionAuth) {
        this.drafts = drafts;
        this.sessionAuth = sessionAuth;
    }

    /** 新建技能草稿：空白生成占位 frontmatter；skill_md_raw 可为单 SKILL.md 导入预填；
     * icon_key（2026-12-04 R4）随创建一次写入（可选，须命中本地注册表）。 */
    @PostMapping("/skills/draft")
    Map<String, Object> createDraft(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody Map<String, Object> body) {
        return drafts.createDraft(
                actor(authorization),
                stringValue(body.get("skill_md_raw")),
                stringValue(body.get("display_name")),
                stringValue(body.get("category_code")),
                stringValue(body.get("icon_key")));
    }

    /** 技能 zip 导入：解析建草稿工作区，不建版本；icon_key 随导入一次写入。 */
    @PostMapping(value = "/skills/import-zip", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    Map<String, Object> importZip(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "category_code", required = false) String categoryCode,
            @RequestParam(value = "icon_key", required = false) String iconKey) {
        return drafts.importZip(actor(authorization), file, categoryCode, iconKey);
    }

    /** 草稿文件树＋能力投影（published 无草稿时返回空树，供编辑器渲染 revert 入口）。 */
    @GetMapping("/{id}/draft/files")
    Map<String, Object> listFiles(@PathVariable("id") String id) {
        return drafts.listFiles(id);
    }

    @GetMapping("/{id}/draft/files/content")
    Map<String, Object> readFile(
            @PathVariable("id") String id, @RequestParam("path") String path) {
        return drafts.readFile(id, path);
    }

    /** 新建草稿文件（POST）与保存（PUT）同语义；仅草稿态可用。 */
    @PostMapping("/{id}/draft/files")
    Map<String, Object> createFile(
            @PathVariable("id") String id, @RequestBody Map<String, Object> body) {
        return drafts.writeFile(id, stringValue(body.get("path")), stringValue(body.get("content")));
    }

    @PutMapping("/{id}/draft/files/content")
    Map<String, Object> writeFile(
            @PathVariable("id") String id, @RequestBody Map<String, Object> body) {
        return drafts.writeFile(id, stringValue(body.get("path")), stringValue(body.get("content")));
    }

    @DeleteMapping("/{id}/draft/files/content")
    Map<String, Object> deleteFile(
            @PathVariable("id") String id, @RequestParam("path") String path) {
        return drafts.deleteFile(id, path);
    }

    /** 草稿二进制单文件上传（D7）：multipart file＋path；字节无损，文件夹由前端逐文件调用。 */
    @PostMapping(value = "/{id}/draft/files/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    Map<String, Object> uploadFile(
            @PathVariable("id") String id,
            @RequestParam("path") String path,
            @RequestParam("file") MultipartFile file) {
        return drafts.uploadFile(id, path, file);
    }

    /** published→草稿基线（解最新 published 制品回工作区）。 */
    @PostMapping("/{id}/draft/revert")
    Map<String, Object> revert(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return drafts.revert(actor(authorization), id);
    }

    /** 发布草稿：组包→扫描→签名→draft 版本→发布→清草稿。 */
    @PostMapping("/{id}/draft/publish")
    Map<String, Object> publish(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id,
            @RequestBody Map<String, Object> body) {
        return drafts.publish(
                actor(authorization), id, stringValue(body.get("version")),
                stringValue(body.get("changelog")));
    }

    private String actor(String authorization) {
        return sessionAuth.resolve(authorization).accountId();
    }

    private static String stringValue(Object value) {
        return value == null ? null : String.valueOf(value);
    }
}
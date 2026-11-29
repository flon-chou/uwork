package poc;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/** 语义级 JSON 深比较：忽略键序与空白；输出 MISSING / ADDED / CHANGED 路径清单。 */
final class JsonDiff {

    record Result(List<String> missing, List<String> added, List<String> changed) {
        boolean same() {
            return missing.isEmpty() && added.isEmpty() && changed.isEmpty();
        }
    }

    private JsonDiff() {}

    static Result compare(JsonNode original, JsonNode actual) {
        List<String> missing = new ArrayList<>();
        List<String> added = new ArrayList<>();
        List<String> changed = new ArrayList<>();
        walk("$", original, actual, missing, added, changed);
        return new Result(missing, added, changed);
    }

    private static void walk(
            String path,
            JsonNode a,
            JsonNode b,
            List<String> missing,
            List<String> added,
            List<String> changed) {
        if (a == null) {
            if (b != null && !b.isNull()) {
                added.add(path);
            }
            return;
        }
        if (b == null) {
            missing.add(path + describe(a));
            return;
        }
        if (a.isObject() && b.isObject()) {
            ObjectNode ao = (ObjectNode) a;
            ObjectNode bo = (ObjectNode) b;
            Iterator<Map.Entry<String, JsonNode>> it = ao.properties().iterator();
            while (it.hasNext()) {
                Map.Entry<String, JsonNode> e = it.next();
                String key = e.getKey();
                walk(path + "." + key, e.getValue(), bo.get(key), missing, added, changed);
            }
            Iterator<Map.Entry<String, JsonNode>> jt = bo.properties().iterator();
            while (jt.hasNext()) {
                Map.Entry<String, JsonNode> e = jt.next();
                if (!ao.has(e.getKey())) {
                    added.add(path + "." + e.getKey() + describe(e.getValue()));
                }
            }
            return;
        }
        if (a.isArray() && b.isArray()) {
            int n = Math.max(a.size(), b.size());
            for (int i = 0; i < n; i++) {
                walk(path + "[" + i + "]", a.get(i), b.get(i), missing, added, changed);
            }
            return;
        }
        if (a.isNull() && b.isNull()) {
            return;
        }
        if (a.getNodeType() != b.getNodeType()) {
            changed.add(path + " " + a.getNodeType() + "→" + b.getNodeType());
            return;
        }
        if (a.isNumber()) {
            if (a.decimalValue().compareTo(b.decimalValue()) != 0) {
                changed.add(path + " " + a + "→" + b);
            }
            return;
        }
        if (!a.equals(b)) {
            changed.add(path + " " + a + "→" + b);
        }
    }

    private static String describe(JsonNode node) {
        if (node.isNull()) {
            return "(null)";
        }
        if (node.isValueNode()) {
            String text = node.asText();
            return "(" + (text.length() > 40 ? text.substring(0, 40) + "…" : text) + ")";
        }
        return node.isArray() ? "([])" : "({})";
    }
}

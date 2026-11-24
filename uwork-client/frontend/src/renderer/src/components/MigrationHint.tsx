import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Space, message } from "antd";
import { useNavigate } from "react-router";

export function MigrationHint() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["migration-hint"],
    staleTime: Infinity,
    queryFn: () => window.uwork.migration.hint(),
  });
  const dismiss = useMutation({
    mutationFn: () => window.uwork.migration.dismissHint(),
    onSuccess: () => {
      queryClient.setQueryData(["migration-hint"], {
        legacy_detected: data?.legacy_detected === true, hint_dismissed: true,
      });
    },
    onError: () => message.error("无法保存跳过状态，请稍后重试"),
  });

  if (data?.legacy_detected !== true || data.hint_dismissed === true) return null;
  return (
    <Alert
      data-testid="migration-hint"
      type="info"
      showIcon
      title="检测到旧版本数据"
      description="发现旧版能力安装记录，可导入到当前版本（旧目录只读，不修改）。"
      action={(
        <Space>
          <Button size="small" onClick={() => navigate("/migration")}>前往导入</Button>
          <Button size="small" loading={dismiss.isPending} onClick={() => dismiss.mutate()}>
            不再提示
          </Button>
        </Space>
      )}
    />
  );
}

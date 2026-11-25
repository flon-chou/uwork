import { Card, Typography } from "antd";
import { AppearanceGallery } from "../../components/AppearanceGallery";

export function AppearancePage() {
  return (
    <Card>
      <div data-testid="appearance-mode">
        <Typography.Paragraph type="secondary">
          选择浅色、深色或跟随系统；外观仅对本设备生效。
        </Typography.Paragraph>
        <AppearanceGallery />
      </div>
    </Card>
  );
}

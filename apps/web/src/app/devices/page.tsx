import Link from "next/link";
import { DevicesWorkbench } from "../../components/DevicesWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function DevicesPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="资产与配置"
        title="手机分组与设备管理"
        description="按发布手机划分账号分组，签发一次性短期绑定码防串组，支持随时吊销已绑定设备并保留完整审计轨迹。"
        actions={
          <Link href="/m" className="studio-btn-secondary px-3.5 py-2 text-xs">
            预览手机取稿页 →
          </Link>
        }
      />
      <DevicesWorkbench />
    </div>
  );
}

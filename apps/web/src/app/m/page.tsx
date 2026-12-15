import { MobileClaimWorkbench } from "../../components/MobileClaimWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function MobileClaimPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="审核与发布"
        title="待发布取稿台"
        description="手机与电脑同源领取最新定稿文案与按序原图，支持一键复制、无损发布包下载、跨日含价核对与发布记录回填。"
      />
      <MobileClaimWorkbench />
    </div>
  );
}

import Link from "next/link";
import { ReviewWorkbench } from "../../components/ReviewWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function ReviewPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="审核与发布"
        title="对照审核与定稿"
        description="核验文案检查、零客复查、报价版本一致与按序选图，通过后冻结为不可变发布版本；发起修订将即刻拦截旧版本领取。"
        actions={
          <Link href="/m" className="studio-btn-primary px-4 py-2 text-xs">
            前往手机取稿台 →
          </Link>
        }
      />
      <ReviewWorkbench />
    </div>
  );
}

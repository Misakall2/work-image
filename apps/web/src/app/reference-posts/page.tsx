import Link from "next/link";
import { ReferencePostsWorkbench } from "../../components/ReferencePostsWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function ReferencePostsPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="选题与创作"
        title="参考作品库"
        description="收录与沉淀优质装修参考图文、历史修订正文与互动快照，支持跨账号与跨平台复用生成新任务。"
        actions={
          <Link href="/batch" className="studio-btn-secondary px-3.5 py-2 text-xs">
            去同源批量改写 →
          </Link>
        }
      />
      <ReferencePostsWorkbench />
    </div>
  );
}

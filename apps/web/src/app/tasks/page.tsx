import Link from "next/link";
import { StudioPageHeader } from "../../components/StudioShell";
import { TasksWorkbench } from "../../components/TasksWorkbench";

export default function TasksPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="选题与创作"
        title="笔记创作台"
        description="从参考选题、豆包写稿回填、文案风险与 5% 查重、报价项目核对到前后对比图与报价清单渲染，一站式完成单篇笔记生产。"
        actions={
          <>
            <Link href="/batch" className="studio-btn-secondary px-3.5 py-2 text-xs">
              同源批量改写
            </Link>
            <Link href="/review" className="studio-btn-primary px-4 py-2 text-xs">
              前往审核定稿 →
            </Link>
          </>
        }
      />
      <TasksWorkbench />
    </div>
  );
}

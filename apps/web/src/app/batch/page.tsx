import Link from "next/link";
import { StudioPageHeader } from "../../components/StudioShell";
import { TopicBatchWorkbench } from "../../components/TopicBatchWorkbench";

export default function BatchPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="选题与创作"
        title="同源批量改写"
        description="将同一篇爆款参考分发给多个同工种或跨工种账号，一次性生成带独立标识的批量豆包指令，支持乱序回填、缺篇保留与单篇退回。"
        actions={
          <Link href="/tasks" className="studio-btn-secondary px-3.5 py-2 text-xs">
            返回笔记创作台
          </Link>
        }
      />
      <TopicBatchWorkbench />
    </div>
  );
}

import Link from "next/link";
import { DailySchedulesWorkbench } from "../../components/DailySchedulesWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function SchedulesPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="每日运营"
        title="今日发帖排期"
        description="基于固定发帖名单安排每个账号今日发布稿件，支持临时加号、暂停、昨日待发沿用与并发替换确认审计。"
        actions={
          <Link href="/tasks" className="studio-btn-primary px-4 py-2 text-xs">
            + 去笔记创作台
          </Link>
        }
      />
      <DailySchedulesWorkbench />
    </div>
  );
}

import Link from "next/link";
import { AccountsWorkbench } from "../../components/AccountsWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function AccountsPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="资产与配置"
        title="账号资料卡"
        description="统一管理装修工长与公司账号的昵称、小红书号、城市工种、默认语气与报价项目预设，支持 50 账号批量表格导入与待补主页集中补录。"
        actions={
          <Link href="/schedules" className="studio-btn-secondary px-3.5 py-2 text-xs">
            查看今日排期 →
          </Link>
        }
      />
      <AccountsWorkbench />
    </div>
  );
}

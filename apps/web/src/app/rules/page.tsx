import Link from "next/link";
import { RiskWordRulesWorkbench } from "../../components/RiskWordRulesWorkbench";
import { StudioPageHeader } from "../../components/StudioShell";

export default function RulesPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="资产与配置"
        title="风险词规则库"
        description="维护个人定制的必改禁用词与语境提醒词版本，实时联动创作台内置查词检查与审核定稿门禁。"
        actions={
          <Link href="/review" className="studio-btn-secondary px-3.5 py-2 text-xs">
            前往审核定稿 →
          </Link>
        }
      />
      <RiskWordRulesWorkbench />
    </div>
  );
}

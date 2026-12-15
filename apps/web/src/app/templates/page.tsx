import Link from "next/link";
import { StudioPageHeader } from "../../components/StudioShell";
import { TemplatesWorkbench } from "../../components/TemplatesWorkbench";

export default function TemplatesPage() {
  return (
    <div>
      <StudioPageHeader
        eyebrow="资产与配置"
        title="模板与 Skill 工具"
        description="沉淀可复用的写稿/生图提示词模板，导入声明式 Skill 并校验依赖、试运行预览、绑定到创作台业务按钮。"
        actions={
          <Link href="/tasks" className="studio-btn-secondary px-3.5 py-2 text-xs">
            去创作台使用 →
          </Link>
        }
      />
      <TemplatesWorkbench />
    </div>
  );
}

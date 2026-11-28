import {
  type AppDatabase,
  accounts,
  templateAccountBindings,
  templateVersions,
  templates,
} from "@work-image/db";
import {
  type CreateTemplateRequest,
  type CreateTemplateVersionRequest,
  type ListTemplatesQuery,
  type TemplateDependencyStatus,
  type TemplateDetail,
  type TemplateKind,
  type TemplateSummary,
  type TemplateVersion,
  type UpdateTemplateRequest,
} from "@work-image/shared";
import { and, desc, eq, ilike, inArray, type SQL } from "drizzle-orm";
import { AppContractError } from "../errors.js";

type TemplateRow = typeof templates.$inferSelect;
type TemplateVersionRow = typeof templateVersions.$inferSelect;

function mapVersionRow(row: TemplateVersionRow): TemplateVersion {
  return {
    id: row.id,
    templateId: row.templateId,
    versionNo: row.versionNo,
    contentBody: row.contentBody,
    inputSchema: row.inputSchema ?? {},
    stepsSpec: row.stepsSpec ?? {},
    dependencyStatus: row.dependencyStatus as TemplateDependencyStatus,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapSummary(
  tpl: TemplateRow,
  boundAccountIds: string[],
  latest: TemplateVersionRow,
): TemplateSummary {
  return {
    id: tpl.id,
    kind: tpl.kind as TemplateKind,
    name: tpl.name,
    isGlobal: tpl.isGlobal,
    boundAccountIds,
    latestVersionNo: latest.versionNo,
    latestVersionId: latest.id,
    dependencyStatus: latest.dependencyStatus as TemplateDependencyStatus,
    createdAt: tpl.createdAt.toISOString(),
    updatedAt: tpl.updatedAt.toISOString(),
  };
}

export class TemplatesService {
  constructor(private readonly db: AppDatabase) {}

  async list(
    ownerUserId: string,
    query: ListTemplatesQuery,
  ): Promise<{ items: TemplateSummary[]; total: number }> {
    const conditions: SQL[] = [eq(templates.ownerUserId, ownerUserId)];

    if (query.kind) {
      conditions.push(eq(templates.kind, query.kind));
    }
    if (query.q && query.q.length > 0) {
      conditions.push(ilike(templates.name, `%${query.q}%`));
    }

    const allTemplates = await this.db
      .select()
      .from(templates)
      .where(and(...conditions))
      .orderBy(desc(templates.updatedAt), desc(templates.createdAt));

    if (allTemplates.length === 0) {
      return { items: [], total: 0 };
    }

    const templateIds = allTemplates.map((t) => t.id);

    const [bindings, versions] = await Promise.all([
      this.db
        .select()
        .from(templateAccountBindings)
        .where(
          and(
            eq(templateAccountBindings.ownerUserId, ownerUserId),
            inArray(templateAccountBindings.templateId, templateIds),
          ),
        ),
      this.db
        .select()
        .from(templateVersions)
        .where(
          and(
            eq(templateVersions.ownerUserId, ownerUserId),
            inArray(templateVersions.templateId, templateIds),
          ),
        )
        .orderBy(desc(templateVersions.versionNo)),
    ]);

    const bindingMap = new Map<string, string[]>();
    for (const b of bindings) {
      const list = bindingMap.get(b.templateId) ?? [];
      list.push(b.accountId);
      bindingMap.set(b.templateId, list);
    }

    const latestVersionMap = new Map<string, TemplateVersionRow>();
    for (const v of versions) {
      if (!latestVersionMap.has(v.templateId)) {
        latestVersionMap.set(v.templateId, v);
      }
    }

    const filtered: TemplateSummary[] = [];
    for (const tpl of allTemplates) {
      const latest = latestVersionMap.get(tpl.id);
      if (!latest) continue;
      const boundIds = bindingMap.get(tpl.id) ?? [];

      if (query.accountId && !tpl.isGlobal && !boundIds.includes(query.accountId)) {
        continue;
      }
      filtered.push(mapSummary(tpl, boundIds, latest));
    }

    const total = filtered.length;
    const offset = (query.page - 1) * query.pageSize;
    return {
      items: filtered.slice(offset, offset + query.pageSize),
      total,
    };
  }

  async getDetail(ownerUserId: string, templateId: string): Promise<TemplateDetail> {
    const rows = await this.db
      .select()
      .from(templates)
      .where(and(eq(templates.id, templateId), eq(templates.ownerUserId, ownerUserId)))
      .limit(1);

    const tpl = rows[0];
    if (!tpl) {
      throw new AppContractError(404, "NOT_FOUND", "Template not found");
    }

    const [bindings, versions] = await Promise.all([
      this.db
        .select({ accountId: templateAccountBindings.accountId })
        .from(templateAccountBindings)
        .where(
          and(
            eq(templateAccountBindings.templateId, tpl.id),
            eq(templateAccountBindings.ownerUserId, ownerUserId),
          ),
        ),
      this.db
        .select()
        .from(templateVersions)
        .where(
          and(
            eq(templateVersions.templateId, tpl.id),
            eq(templateVersions.ownerUserId, ownerUserId),
          ),
        )
        .orderBy(desc(templateVersions.versionNo)),
    ]);

    const latest = versions[0];
    if (!latest) {
      throw new AppContractError(500, "INTERNAL_ERROR", "Template has no versions");
    }

    return {
      ...mapSummary(
        tpl,
        bindings.map((b) => b.accountId),
        latest,
      ),
      versions: versions.map(mapVersionRow),
    };
  }

  async create(ownerUserId: string, input: CreateTemplateRequest): Promise<TemplateDetail> {
    const uniqueBoundIds = Array.from(new Set(input.boundAccountIds));

    const templateId = await this.db.transaction(async (tx) => {
      if (!input.isGlobal && uniqueBoundIds.length > 0) {
        const ownedAccounts = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueBoundIds)));
        if (ownedAccounts.length !== uniqueBoundIds.length) {
          throw new AppContractError(404, "NOT_FOUND", "One or more bound accounts not found");
        }
      }

      const inserted = await tx
        .insert(templates)
        .values({
          ownerUserId,
          kind: input.kind,
          name: input.name,
          isGlobal: input.isGlobal,
        })
        .returning({ id: templates.id });

      const created = inserted[0];
      if (!created) {
        throw new Error("Failed to insert template");
      }

      if (!input.isGlobal && uniqueBoundIds.length > 0) {
        await tx.insert(templateAccountBindings).values(
          uniqueBoundIds.map((accountId) => ({
            ownerUserId,
            templateId: created.id,
            accountId,
          })),
        );
      }

      await tx.insert(templateVersions).values({
        ownerUserId,
        templateId: created.id,
        versionNo: 1,
        contentBody: input.contentBody,
        inputSchema: input.inputSchema,
        stepsSpec: input.stepsSpec,
        dependencyStatus: input.dependencyStatus,
      });

      return created.id;
    });

    return this.getDetail(ownerUserId, templateId);
  }

  async updateMeta(
    ownerUserId: string,
    templateId: string,
    patch: UpdateTemplateRequest,
  ): Promise<TemplateDetail> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(templates)
        .where(and(eq(templates.id, templateId), eq(templates.ownerUserId, ownerUserId)))
        .for("update")
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new AppContractError(404, "NOT_FOUND", "Template not found");
      }

      const nextIsGlobal = patch.isGlobal ?? existing.isGlobal;
      const updateValues: Partial<typeof templates.$inferInsert> = {
        updatedAt: now,
      };
      if (patch.name !== undefined) updateValues.name = patch.name;
      if (patch.isGlobal !== undefined) updateValues.isGlobal = patch.isGlobal;

      await tx
        .update(templates)
        .set(updateValues)
        .where(and(eq(templates.id, templateId), eq(templates.ownerUserId, ownerUserId)));

      if (nextIsGlobal) {
        await tx
          .delete(templateAccountBindings)
          .where(
            and(
              eq(templateAccountBindings.templateId, templateId),
              eq(templateAccountBindings.ownerUserId, ownerUserId),
            ),
          );
      } else if (patch.boundAccountIds !== undefined) {
        const uniqueBoundIds = Array.from(new Set(patch.boundAccountIds));
        if (uniqueBoundIds.length > 0) {
          const ownedAccounts = await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(
              and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueBoundIds)),
            );
          if (ownedAccounts.length !== uniqueBoundIds.length) {
            throw new AppContractError(404, "NOT_FOUND", "One or more bound accounts not found");
          }
        }

        await tx
          .delete(templateAccountBindings)
          .where(
            and(
              eq(templateAccountBindings.templateId, templateId),
              eq(templateAccountBindings.ownerUserId, ownerUserId),
            ),
          );

        if (uniqueBoundIds.length > 0) {
          await tx.insert(templateAccountBindings).values(
            uniqueBoundIds.map((accountId) => ({
              ownerUserId,
              templateId,
              accountId,
            })),
          );
        }
      }
    });

    return this.getDetail(ownerUserId, templateId);
  }

  async appendVersion(
    ownerUserId: string,
    templateId: string,
    input: CreateTemplateVersionRequest,
  ): Promise<{ template: TemplateDetail; version: TemplateVersion }> {
    const now = new Date();
    const createdVersion = await this.db.transaction(async (tx) => {
      const locked = await tx
        .select()
        .from(templates)
        .where(and(eq(templates.id, templateId), eq(templates.ownerUserId, ownerUserId)))
        .for("update")
        .limit(1);

      if (!locked[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Template not found");
      }

      const latestRows = await tx
        .select()
        .from(templateVersions)
        .where(
          and(
            eq(templateVersions.templateId, templateId),
            eq(templateVersions.ownerUserId, ownerUserId),
          ),
        )
        .orderBy(desc(templateVersions.versionNo))
        .limit(1);

      const prev = latestRows[0];
      const nextVersionNo = (prev?.versionNo ?? 0) + 1;

      const inserted = await tx
        .insert(templateVersions)
        .values({
          ownerUserId,
          templateId,
          versionNo: nextVersionNo,
          contentBody: input.contentBody,
          inputSchema: input.inputSchema ?? prev?.inputSchema ?? {},
          stepsSpec: input.stepsSpec ?? prev?.stepsSpec ?? {},
          dependencyStatus: input.dependencyStatus ?? prev?.dependencyStatus ?? "ready",
        })
        .returning();

      const versionRow = inserted[0];
      if (!versionRow) {
        throw new Error("Failed to insert new template version");
      }

      await tx
        .update(templates)
        .set({ updatedAt: now })
        .where(and(eq(templates.id, templateId), eq(templates.ownerUserId, ownerUserId)));

      return mapVersionRow(versionRow);
    });

    const template = await this.getDetail(ownerUserId, templateId);
    return { template, version: createdVersion };
  }
}

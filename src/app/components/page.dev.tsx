"use client";

/**
 * /components —— UI 基座组件示例页（仅 dev 暴露，不发布）：
 * 分区展示 @ginkgolab/components 全部 UI 原语（P0 五件套 + P1/P2 + 既有件）。
 * 全页只用语义 token，自身即主题契约的活样例；改组件后跑 pnpm dev 打开
 * http://localhost:3006/components 目检。
 *
 * 不发布机制（双保险）：
 * 1. 文件名 page.dev.tsx——next.config.ts 仅 dev 把 dev.tsx 计入 pageExtensions，
 *    生产构建不生成该路由（发布出去的 runtime 里没有这一页）；
 * 2. NODE_ENV=production → notFound()（下方守卫）——即便路由以非标准方式进入
 *    生产，访问也是 404。维护约束：notFound() 返回 never，本守卫必须恒居组件
 *    树最顶（先于任何 hook/渲染分支）。
 */
import * as React from "react";
import { notFound } from "next/navigation";
import {
  Search,
  Inbox,
  MoreHorizontal,
  Pencil,
  Copy,
  Download,
  Settings,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@ginkgolab/components/ui/button";
import { Input } from "@ginkgolab/components/ui/input";
import { Textarea } from "@ginkgolab/components/ui/textarea";
import { FormField } from "@ginkgolab/components/ui/form-field";
import { Switch } from "@ginkgolab/components/ui/switch";
import { Select } from "@ginkgolab/components/ui/select";
import { Slider } from "@ginkgolab/components/ui/slider";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { Progress } from "@ginkgolab/components/ui/progress";
import { Badge } from "@ginkgolab/components/ui/badge";
import { Skeleton } from "@ginkgolab/components/ui/skeleton";
import { Alert } from "@ginkgolab/components/ui/alert";
import { Toaster, toast } from "@ginkgolab/components/ui/toast";
import { Card, CardHeader, CardTitle, CardDescription, CardBody, CardFooter } from "@ginkgolab/components/ui/card";
import { Separator } from "@ginkgolab/components/ui/separator";
import { EmptyState } from "@ginkgolab/components/ui/empty-state";
import { Avatar } from "@ginkgolab/components/ui/avatar";
import { DropdownMenu } from "@ginkgolab/components/ui/dropdown-menu";
import { Popover } from "@ginkgolab/components/ui/popover";
import { AlertDialog } from "@ginkgolab/components/ui/alert-dialog";
import { Drawer } from "@ginkgolab/components/ui/drawer";
import { Accordion } from "@ginkgolab/components/ui/accordion";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@ginkgolab/components/ui/table";
import { Pagination } from "@ginkgolab/components/ui/pagination";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@ginkgolab/components/ui/breadcrumb";
import { Kbd } from "@ginkgolab/components/ui/kbd";
import { ScrollArea } from "@ginkgolab/components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@ginkgolab/components/ui/tabs-radix";
import { Checkbox } from "@ginkgolab/components/ui/checkbox";
import { CopyButton } from "@ginkgolab/components/ui/copy-button";
import { ChoiceGroup } from "@ginkgolab/components/ui/choice-group";
import { FieldInput } from "@ginkgolab/components/ui/field-input";
import { RadioGroup, RadioGroupItem } from "@ginkgolab/components/ui/radio-group";
import { WorkspaceTabs } from "@ginkgolab/components/ui/tabs";
import { Hint } from "@ginkgolab/components/ui/hint";
import { HoverTooltip } from "@ginkgolab/components/ui/hover-tooltip";
import { PlainDialog } from "@ginkgolab/components/ui/dialog-plain";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@ginkgolab/components/ui/tooltip";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@ginkgolab/components/ui/collapsible";

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {description && (
          <p className="mt-0.5 text-xs text-foreground-faint">{description}</p>
        )}
      </div>
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface-sunken p-4">
        {children}
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="w-24 shrink-0 text-xs text-foreground-faint">{label}</span>
      {children}
    </div>
  );
}

export default function ComponentsPage() {
  // 开发验收页：生产构建直接 404（路由级门控——页面代码仍会打进 bundle，
  // 仅 URL 不可达）。维护约束：notFound() 返回 never，本守卫必须恒居所有
  // hooks 之前，不可把 hooks 上移到守卫之前。
  if (process.env.NODE_ENV === "production") notFound();

  // —— 交互态 ——
  const [switchOn, setSwitchOn] = React.useState(true);
  const [selectVal, setSelectVal] = React.useState("b");
  const [slider, setSlider] = React.useState(40);
  const [accOpen, setAccOpen] = React.useState<string[]>(["a"]);
  const [page, setPage] = React.useState(5);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [inputVal, setInputVal] = React.useState("");
  const [choiceSingle, setChoiceSingle] = React.useState<string[]>(["方案 A"]);
  const [choiceMulti, setChoiceMulti] = React.useState<string[]>([]);
  const [fieldText, setFieldText] = React.useState("");
  const [fieldPwd, setFieldPwd] = React.useState("");
  const [fieldDate, setFieldDate] = React.useState("2026-03-15");
  const [radioVal, setRadioVal] = React.useState("weekly");
  const [wsTab, setWsTab] = React.useState("overview");
  const [plainOpen, setPlainOpen] = React.useState(false);
  const [collOpen, setCollOpen] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-4 py-8">
      <header className="flex flex-col gap-1">
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/">首页</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>组件示例</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <h1 className="font-heading text-base font-medium">UI 基座组件示例</h1>
        <p className="text-xs text-foreground-faint">
          @ginkgolab/components 全量原语 · 快捷键 <Kbd>⌘</Kbd> <Kbd>K</Kbd> · 开发验收页
        </p>
      </header>

      <Section title="按钮 Button" description="六个 variant × 尺寸档；loading 态组合 Spinner">
        <Row label="variants">
          <Button>主按钮</Button>
          <Button variant="secondary">次级</Button>
          <Button variant="outline">描边</Button>
          <Button variant="ghost">幽灵</Button>
          <Button variant="destructive">危险</Button>
          <Button variant="link">链接</Button>
          <Button disabled>禁用</Button>
        </Row>
        <Row label="sizes">
          <Button size="xs">XS</Button>
          <Button size="sm">SM</Button>
          <Button size="default">MD</Button>
          <Button size="lg">LG</Button>
          <Button size="icon-sm">
            <Settings />
          </Button>
        </Row>
        <Row label="loading">
          <Button disabled>
            <Spinner label="加载中" size="sm" className="text-primary-foreground" />
            处理中
          </Button>
        </Row>
      </Section>

      <Section title="表单 Form" description="Input/Textarea/FormField/Switch/Select/Slider；FormField 自动注入 aria 关联">
        <div className="grid max-w-md grid-cols-1 gap-4">
          <FormField
            label="数据源名称"
            description="仅限字母、数字与连字符"
            error={formError ?? undefined}
          >
            <Input
              value={inputVal}
              onChange={(e) => {
                setInputVal(e.target.value);
                setFormError(e.target.value.includes(" ") ? "名称不能含空格" : null);
              }}
              placeholder="my-datasource"
            />
          </FormField>
          <FormField label="备注" required>
            <Textarea rows={3} placeholder="多行说明…" />
          </FormField>
          <Row label="Switch">
            <Switch checked={switchOn} onChange={setSwitchOn} ariaLabel="示例开关" />
            <span className="text-xs text-muted-foreground">{switchOn ? "开" : "关"}</span>
          </Row>
          <Row label="Select">
            <Select
              value={selectVal}
              onChange={setSelectVal}
              ariaLabel="示例下拉"
              className="w-40"
              options={[
                { value: "a", label: "选项甲" },
                { value: "b", label: "选项乙" },
                { value: "c", label: "选项丙", disabled: true },
              ]}
            />
          </Row>
          <Row label="Slider">
            <Slider value={[slider]} onValueChange={(v) => setSlider(v[0])} className="w-48" />
            <span className="text-xs text-muted-foreground">{slider}</span>
          </Row>
          <Row label="Checkbox">
            <Checkbox id="cb-demo" />
            <label htmlFor="cb-demo" className="text-xs text-muted-foreground">
              记住我的选择
            </label>
          </Row>
        </div>
      </Section>

      <Section title="反馈 Feedback" description="Spinner/Progress/Badge/Skeleton/Alert/Toast">
        <Row label="Spinner">
          <Spinner label="加载中" />
          <Spinner label="加载中" size="sm" className="text-brand-fg" />
        </Row>
        <Row label="Progress">
          <Progress value={62} label="上传进度" className="w-56" />
          <span className="text-xs text-muted-foreground">62%</span>
        </Row>
        <Row label="Badge">
          <Badge>默认</Badge>
          <Badge variant="success">成功</Badge>
          <Badge variant="warning">警告</Badge>
          <Badge variant="danger">危险</Badge>
          <Badge variant="info">信息</Badge>
          <Badge variant="outline">描边</Badge>
        </Row>
        <Row label="Skeleton">
          <div className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
        </Row>
        <div className="flex max-w-md flex-col gap-2">
          <Alert tone="info">提示：数据源schema每小时自动同步一次。</Alert>
          <Alert tone="success" title="连接成功">延迟 42ms，已同步 12 张表。</Alert>
          <Alert tone="warning">连接较慢，查询可能超时。</Alert>
          <Alert tone="danger" title="连接失败">请检查主机与凭据后重试。</Alert>
        </div>
        <Row label="Toast">
          <Button variant="outline" size="sm" onClick={() => toast.success("已复制到剪贴板")}>
            toast.success
          </Button>
          <Button variant="outline" size="sm" onClick={() => toast.error("保存失败，请重试")}>
            toast.error
          </Button>
          <Button variant="outline" size="sm" onClick={() => toast.info("这是一条信息提示")}>
            toast.info
          </Button>
        </Row>
      </Section>

      <Section title="浮层 Overlay" description="DropdownMenu/Popover 均为自绘零 Radix，可进插件 IIFE">
        <Row label="DropdownMenu">
          <DropdownMenu
            items={[
              { value: "rename", label: "重命名" },
              { value: "copy", label: "复制", separated: true },
              { value: "download", label: "导出" },
              { value: "delete", label: "删除", danger: true, separated: true },
            ]}
            onSelect={(v) => toast(`触发动作：${v}`)}
            ariaLabel="行操作"
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label="更多操作">
                <MoreHorizontal />
              </Button>
            }
          />
        </Row>
        <Row label="Popover">
          <Popover
            ariaLabel="列设置"
            trigger={
              <Button variant="outline" size="sm">
                <SlidersHorizontal /> 列设置
              </Button>
            }
          >
            <div className="flex flex-col gap-2 text-xs">
              <div className="font-medium text-foreground">显示列</div>
              {["名称", "行数", "更新时间"].map((c, i) => (
                <label key={c} className="flex items-center gap-2 text-muted-foreground">
                  <Checkbox id={`col-${i}`} defaultChecked />
                  {c}
                </label>
              ))}
            </div>
          </Popover>
        </Row>
        <Row label="AlertDialog">
          <Button variant="destructive" size="sm" onClick={() => setConfirmOpen(true)}>
            删除数据源…
          </Button>
          <AlertDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            tone="danger"
            title="删除数据源？"
            description="将移除本地缓存与连接配置，此操作不可撤销。"
            confirmLabel="确认删除"
            onConfirm={() => {
              setConfirmOpen(false);
              toast.error("已删除（示例）");
            }}
          />
        </Row>
        <Row label="Drawer">
          <Button variant="outline" size="sm" onClick={() => setDrawerOpen(true)}>
            打开侧滑面板
          </Button>
          <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} label="面板设置" title="面板设置">
            <div className="flex flex-col gap-3 text-xs text-muted-foreground">
              <p>侧滑抽屉：焦点陷阱 / 滚动锁 / Escape 关闭 / 焦点归还齐备。</p>
              <Input placeholder="面板内输入框" aria-label="面板内输入框" />
              <Button size="sm" onClick={() => setDrawerOpen(false)}>
                完成
              </Button>
            </div>
          </Drawer>
        </Row>
      </Section>

      <Section title="结构 Structure" description="Card/Separator/EmptyState/Avatar/Accordion/Tabs">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>数据源概览</CardTitle>
              <CardDescription>最近 24 小时同步状态</CardDescription>
            </CardHeader>
            <CardBody>
              <div className="flex items-center gap-2">
                <Avatar alt="pg" />
                <div className="text-xs text-muted-foreground">postgresql · 生产库</div>
                <Badge variant="success" className="ml-auto">
                  已连接
                </Badge>
              </div>
            </CardBody>
            <CardFooter>
              <Button size="xs" variant="outline">
                查看详情
              </Button>
              <CopyButton text="postgresql://…" />
            </CardFooter>
          </Card>
          <EmptyState
            icon={<Inbox />}
            title="暂无查询记录"
            description="从左侧选择数据源开始你的第一次探索。"
          >
            <Button size="sm">新建查询</Button>
          </EmptyState>
        </div>
        <Separator />
        <Accordion
          items={[
            { value: "a", title: "什么是数据源映射？", content: "跨源映射把两个数据源的同类字段关联起来，供联合分析使用。" },
            { value: "b", title: "如何调整同步频率？", content: "在设置 → 数据源中按源配置，最小间隔一小时。" },
            { value: "c", title: "禁用项示例", content: "这一项不会展开。", disabled: true },
          ]}
          openValues={accOpen}
          onToggle={(v) =>
            setAccOpen((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]))
          }
        />
        <Tabs defaultValue="t1">
          <TabsList>
            <TabsTrigger value="t1">概览</TabsTrigger>
            <TabsTrigger value="t2">Schema</TabsTrigger>
            <TabsTrigger value="t3">日志</TabsTrigger>
          </TabsList>
          <TabsContent value="t1">
            <div className="text-xs text-muted-foreground">Tabs 内容一（Radix 复合形态，宿主专用）。</div>
          </TabsContent>
          <TabsContent value="t2">
            <div className="text-xs text-muted-foreground">Tabs 内容二。</div>
          </TabsContent>
          <TabsContent value="t3">
            <div className="text-xs text-muted-foreground">Tabs 内容三。</div>
          </TabsContent>
        </Tabs>
      </Section>

      <Section title="数据 Data" description="Table/Pagination/ScrollArea/Kbd">
        <div className="rounded-lg border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>表名</TableHead>
                <TableHead>行数</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {[
                { name: "orders", rows: "1.2M", ok: true },
                { name: "users", rows: "86K", ok: true },
                { name: "events_raw", rows: "—", ok: false },
              ].map((r) => (
                <TableRow key={r.name}>
                  <TableCell className="font-mono text-xs">{r.name}</TableCell>
                  <TableCell className="text-muted-foreground">{r.rows}</TableCell>
                  <TableCell>
                    {r.ok ? (
                      <Badge variant="success">已同步</Badge>
                    ) : (
                      <Badge variant="warning">待同步</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu
                      items={[
                        { value: "copy", label: "复制表名" },
                        { value: "drop", label: "删除", danger: true },
                      ]}
                      onSelect={() => {}}
                      ariaLabel={`${r.name} 操作`}
                      trigger={
                        <Button variant="ghost" size="icon-xs" aria-label={`${r.name} 操作`}>
                          <MoreHorizontal />
                        </Button>
                      }
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <Row label="Pagination">
          <Pagination page={page} pageCount={12} onChange={setPage} />
          <span className="text-xs text-muted-foreground">第 {page} / 12 页</span>
        </Row>
        <Row label="ScrollArea">
          <ScrollArea className="h-24 w-64 rounded-lg border border-border bg-card p-3">
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              {Array.from({ length: 12 }, (_, i) => (
                <span key={i}>滚动条目 {i + 1} —— token 化细滚动条</span>
              ))}
            </div>
          </ScrollArea>
        </Row>
        <Row label="搜索提示">
          <Search className="size-3.5 text-foreground-faint" />
          <span className="text-xs text-muted-foreground">按</span>
          <Kbd>⌘</Kbd>
          <Kbd>K</Kbd>
          <span className="text-xs text-muted-foreground">快速搜索</span>
        </Row>
        <Row label="图标钮">
          <Button variant="ghost" size="icon-sm" aria-label="下载">
            <Download />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="编辑">
            <Pencil />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="复制">
            <Copy />
          </Button>
        </Row>
      </Section>

      <Section title="交互卡控件 InteractionSpec" description="ChoiceGroup/FieldInput/DatePicker——LLM 动态信息收集卡的表单原语（docs/interaction-spec-plan.md）；Select 上文已示">
        <Row label="ChoiceGroup 单选">
          <ChoiceGroup
            options={["方案 A", "方案 B", "方案 C"]}
            value={choiceSingle}
            onChange={setChoiceSingle}
            aria-label="选择方案"
          />
          <span className="text-xs text-foreground-faint">{choiceSingle.join("、") || "未选择"}</span>
        </Row>
        <Row label="ChoiceGroup 多选">
          <ChoiceGroup
            options={["日志", "指标", "链路"]}
            value={choiceMulti}
            onChange={setChoiceMulti}
            multiple
            aria-label="观测维度"
          />
          <span className="text-xs text-foreground-faint">{choiceMulti.join("、") || "未选择"}</span>
        </Row>
        <div className="grid w-full max-w-md grid-cols-2 gap-3">
          <FieldInput name="demo-text" label="环境名" placeholder="prod" value={fieldText} onChange={setFieldText} />
          <FieldInput name="demo-pwd" label="API Key" type="password" value={fieldPwd} onChange={setFieldPwd} />
          <FieldInput name="demo-note" label="备注" type="textarea" required={false} value="" onChange={() => {}} />
          <FieldInput
            name="demo-date"
            label="上线日期"
            type="date"
            min="2026-01-01"
            max="2026-12-31"
            locale="zh-CN"
            value={fieldDate}
            onChange={setFieldDate}
          />
        </div>
        <p className="text-xs text-foreground-faint">
          DatePicker：自绘月历（Intl 驱动 i18n，周起始跟随 locale），当前值 {fieldDate || "未选择"}
        </p>
      </Section>

      <Section title="补充原语 Extras" description="RadioGroup/WorkspaceTabs/Hint/HoverTooltip/Tooltip/PlainDialog/Collapsible">
        <Row label="RadioGroup">
          <RadioGroup value={radioVal} onValueChange={setRadioVal} className="flex-row gap-4">
            <span className="flex items-center gap-1.5 text-xs">
              <RadioGroupItem value="weekly" id="rg-w" />
              <label htmlFor="rg-w">每周</label>
            </span>
            <span className="flex items-center gap-1.5 text-xs">
              <RadioGroupItem value="monthly" id="rg-m" />
              <label htmlFor="rg-m">每月</label>
            </span>
          </RadioGroup>
          <span className="text-xs text-foreground-faint">{radioVal}</span>
        </Row>
        <Row label="WorkspaceTabs">
          <WorkspaceTabs
            tabs={[
              { value: "overview", label: "总览" },
              { value: "logs", label: "日志" },
              { value: "settings", label: "设置" },
            ]}
            value={wsTab}
            onChange={setWsTab}
          />
          <span className="text-xs text-foreground-faint">{wsTab}</span>
        </Row>
        <Row label="Hint / Tooltip">
          <Hint label="原 title 属性的轻量替代" side="bottom">
            <Button variant="outline" size="sm">悬停提示 Hint</Button>
          </Hint>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline" size="sm">Radix Tooltip</Button>
              </TooltipTrigger>
              <TooltipContent>宿主场景用（完整 react-dom 上下文）</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <HoverTooltip content={<span className="text-xs">HoverTooltip：面板可放任意 ReactNode</span>}>
            <Button variant="outline" size="sm">富提示 HoverTooltip</Button>
          </HoverTooltip>
        </Row>
        <Row label="PlainDialog">
          <Button variant="outline" size="sm" onClick={() => setPlainOpen(true)}>
            打开零 Radix 模态（插件 IIFE 可用）
          </Button>
          <span className="text-xs text-foreground-faint">焦点陷阱 + 滚动锁 + Escape 只关自己</span>
        </Row>
        <div className="w-full">
          <Collapsible open={collOpen} onOpenChange={setCollOpen}>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm">
                {collOpen ? "收起" : "展开"} Collapsible
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 rounded-lg border border-border bg-card p-3 text-xs text-foreground-subtle">
                折叠内容区——动画与无障碍由 Radix Collapsible 承载
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
        <PlainDialog open={plainOpen} onClose={() => setPlainOpen(false)} label="示例模态">
          <div className="flex flex-col gap-3 p-5">
            <h3 className="text-sm font-medium text-foreground">零 Radix 模态</h3>
            <p className="text-xs text-foreground-subtle">
              dialog-plain：无 Portal 依赖，可在插件 IIFE 环境使用；宿主场景请用 Radix 版 dialog。
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => setPlainOpen(false)}>知道了</Button>
            </div>
          </div>
        </PlainDialog>
      </Section>

      {/* toast 渲染层（本页演示挂载点） */}
      <Toaster dismissLabel="关闭提示" />

      <footer className="pb-4 text-center text-2xs text-foreground-faint">
        组件源码与契约见 packages/ginkgo-components · 规划见 docs/components-roadmap.md
      </footer>
    </main>
  );
}

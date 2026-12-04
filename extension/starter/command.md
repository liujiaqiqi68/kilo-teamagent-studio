---
description: 按项目的岗位和验收条件分派团队任务
agent: teamagent
---

<!-- teamagent-template: 1.5.0 -->

用户目标如下。

$ARGUMENTS

多步工作先无参数调用 teamagent_status 取得当前会话的计划路径，用 edit 写入任务、依赖和交付检查。可机器验收的任务用无参数 teamagent_run 执行；含定性或人工验收的工作用无参数 teamagent_plan 登记清单，再用原生 task 按岗位分派。延续已有目标时先查原计划及回执。汇报各任务的实际子会话、交付路径、验收结果和仍待决定之处。简单问答可直接回答。


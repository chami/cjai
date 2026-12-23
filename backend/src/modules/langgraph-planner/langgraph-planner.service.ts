/**
 * Module 6, step 4: the planning agent. Runs the plan-and-execute graph in
 * planner-graph.ts; each plan step is carried out by a sub-agent, which is
 * the step 1 graph with read-only tools.
 */
import { BaseMessage, HumanMessage } from '@langchain/core/messages';
import { BadGatewayException, HttpException, Injectable } from '@nestjs/common';
import { ToolRegistry } from '../assistant/tool-registry';
import type { ToolContext } from '../assistant/tools';
import {
  finalText,
  LangChainAssistantService,
  ToolCallingModel,
} from '../langchain-assistant/langchain-assistant.service';
import { langChainTools } from '../langchain-assistant/langchain-tools';
import {
  buildAssistantGraph,
  lastAiMessage,
  MAX_TURNS,
} from '../langgraph-assistant/assistant-graph';
import { PlannerAnswer } from './dto/planner.dto';
import {
  buildPlannerGraph,
  type PlannerDeps,
  type PlannerStateType,
  planTools,
} from './planner-graph';

@Injectable()
export class LangGraphPlannerService extends LangChainAssistantService {
  async investigate(
    question: string,
    ctx: ToolContext,
  ): Promise<PlannerAnswer> {
    const organisation = this.organisation(ctx.clientId);
    const today = new Date().toISOString().slice(0, 10);

    const graph = buildPlannerGraph(this.plannerDeps(organisation, today, ctx));

    try {
      const final = await graph.invoke({ question }, { recursionLimit: 40 });
      return this.toAnswer(final);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.logger.error(
        `planner failed: ${e instanceof Error ? e.message : e}`,
      );
      throw new BadGatewayException(
        `The investigation could not finish: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  /** The models and the step runner the planner graph needs. */
  protected plannerDeps(
    organisation: string,
    today: string,
    ctx: ToolContext,
  ): PlannerDeps {
    return {
      planModel: this.guarded(this.bindModel([planTools.submitPlan])),
      replanModel: this.guarded(this.bindModel([planTools.updatePlan])),
      answerModel: this.guarded(this.bindModel([])),
      runStep: this.stepRunner(organisation, ctx),
      organisation,
      today,
    };
  }

  /** The reply for the page, from a finished (or stopped) run's state. */
  protected toAnswer(state: PlannerStateType): PlannerAnswer {
    return {
      question: state.question,
      plan: state.plan,
      answer: state.answer,
      toolCalls: state.records.map((r) => ({
        name: r.name,
        input: r.input,
        output: r.output,
        isError: r.isError,
        durationMs: r.durationMs,
        attempts: r.attempts,
        turn: r.turn,
        step: r.step,
      })),
      modelCalls: state.modelCalls,
      replans: state.replans,
    };
  }

  /**
   * Carries out one plan step: the step 1 graph (agent ⇄ tools) as a
   * sub-agent, with only the read tools. It never prepares a write.
   */
  protected stepRunner(organisation: string, ctx: ToolContext) {
    const registry = this.readOnlyRegistry();
    const tools = langChainTools(registry, ctx);
    const subAgent = buildAssistantGraph({
      model: this.guarded(this.bindModel(tools)),
      tools: new Map(tools.map((t) => [t.name, t])),
      registry,
      ctx,
      onToolCall: (r) => this.logToolCall(r, ctx),
      // The viewer prompt: look at data, take no actions.
      system: this.startMessages(organisation, [], {
        ...ctx,
        role: 'viewer',
      })[0],
    });

    return async (task: string) => {
      const final = await subAgent.invoke(
        { messages: [new HumanMessage(task)] },
        { recursionLimit: MAX_TURNS * 2 + 2 },
      );
      const last = lastAiMessage(final.messages);
      const unfinished = !!last?.tool_calls?.length;
      return {
        result: unfinished
          ? '(This step did not finish within the turn limit.)'
          : last
            ? finalText(last)
            : '',
        records: final.records,
        modelCalls: final.turns,
      };
    };
  }

  /** A registry with only the tools that read: nothing here can change data. */
  private readOnlyRegistry(): ToolRegistry {
    const all = this.assistant.registry;
    return new ToolRegistry().register(
      ...all
        .names()
        .map((n) => all.get(n)!)
        .filter((t) => t.effect === 'read'),
    );
  }

  /** The model, with its errors turned into the usual HTTP errors. */
  protected guarded(model: ToolCallingModel): ToolCallingModel {
    return {
      invoke: (messages: BaseMessage[]) => this.invoke(model, messages),
    } as unknown as ToolCallingModel;
  }
}

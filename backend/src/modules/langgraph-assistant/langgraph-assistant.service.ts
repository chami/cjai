/**
 * Module 6, step 1: the Assistant run by LangGraph.
 *
 * Everything except the loop comes from the LangChain Assistant (this class
 * extends it): the Claude model, the tools and their safety layers, the
 * prompt, logging and error handling. Only chat() differs: instead of a
 * while loop, it builds the graph in assistant-graph.ts and lets LangGraph
 * run it.
 */
import type { BaseMessage } from '@langchain/core/messages';
import { BadRequestException, Injectable } from '@nestjs/common';
import { AssistantReply, ChatMessageDto } from '../assistant/dto/assistant.dto';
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
} from './assistant-graph';

@Injectable()
export class LangGraphAssistantService extends LangChainAssistantService {
  async chat(
    history: ChatMessageDto[],
    ctx: ToolContext,
  ): Promise<AssistantReply> {
    if (history.at(-1)?.role !== 'user')
      throw new BadRequestException('The last message must be from the user.');
    const organisation = this.organisation(ctx.clientId);

    const graph = this.graphFor(ctx);
    // Run the graph from START to END. The state it returns has every
    // message, every tool record and the number of model calls.
    const final = await graph.invoke(
      { messages: this.startMessages(organisation, history, ctx) },
      // LangGraph's own safety net: at most this many node runs (2 per turn).
      { recursionLimit: MAX_TURNS * 2 + 2 },
    );

    const last = lastAiMessage(final.messages);
    const stoppedEarly = !!last?.tool_calls?.length; // ended by the turn limit
    const records = final.records;
    return {
      reply: stoppedEarly
        ? 'I stopped after too many steps without finishing. Try a narrower question.'
        : last
          ? finalText(last)
          : '',
      toolCalls: records.map((r) => ({
        name: r.name,
        input: r.input,
        output: r.output,
        isError: r.isError,
        durationMs: r.durationMs,
        attempts: r.attempts,
        turn: r.turn,
      })),
      pendingActions: records.flatMap((r) =>
        r.pendingAction ? [r.pendingAction] : [],
      ),
      turns: final.turns,
      stopReason: String(last?.response_metadata?.stop_reason ?? ''),
    };
  }

  /** The graph as a Mermaid diagram, for the page to show. */
  async diagram(): Promise<string> {
    const graph = this.graphFor({ clientId: '', role: 'viewer' }, false);
    return (await graph.getGraphAsync({})).drawMermaid();
  }

  /** The compiled graph for this caller: their tools, the model, our safety layers. */
  private graphFor(ctx: ToolContext, connect = true) {
    const registry = this.assistant.registry;
    const tools = langChainTools(registry, ctx);
    const bound = connect ? this.bindModel(tools) : undefined;
    // Wrap the model so its errors become the same HTTP errors as before.
    const model = {
      invoke: (messages: BaseMessage[]) => this.invoke(bound!, messages),
    } as unknown as ToolCallingModel;
    return buildAssistantGraph({
      model,
      tools: new Map(tools.map((t) => [t.name, t])),
      registry,
      ctx,
      onToolCall: (r) => this.logToolCall(r, ctx),
    });
  }
}

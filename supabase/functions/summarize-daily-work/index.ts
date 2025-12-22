import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createSummarizeDailyWorkHandler } from "../_shared/routers/summarize-daily-work.ts";

serve(createSummarizeDailyWorkHandler());

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createFullProjectDocumentationHandler } from "../_shared/routers/full-project-documentation.ts";

serve(createFullProjectDocumentationHandler());

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  console.log('=== CHANGE PASSWORD FUNCTION START ===')
  console.log('Method:', req.method)
  console.log('Headers:', Object.fromEntries(req.headers.entries()))
  
  // Handle CORS
  if (req.method === 'OPTIONS') {
    console.log('CORS preflight handled')
    return new Response(null, { headers: corsHeaders })
  }

  try {
    console.log('Processing request...')
    
    // For now, just return success to test if function works at all
    return new Response(
      JSON.stringify({ 
        message: 'Password function is working', 
        timestamp: new Date().toISOString(),
        method: req.method
      }),
      { 
        status: 200, 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      }
    )

  } catch (error) {
    console.error('ERROR:', error)
    return new Response(
      JSON.stringify({ 
        error: 'Function error: ' + (error instanceof Error ? error.message : String(error))
      }),
      { 
        status: 500, 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      }
    )
  }
})
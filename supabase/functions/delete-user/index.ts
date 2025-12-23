import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { isSuperAdmin, getCorsHeaders } from '../_shared/workspace-utils.ts'

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  
  console.log('=== DELETE USER FUNCTION START ===')
  
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response(
      JSON.stringify({ error: 'Method not allowed' }),
      { status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const token = authHeader.replace('Bearer ', '')
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    if (!supabaseUrl || !supabaseServiceKey) {
      return new Response(
        JSON.stringify({ error: 'Server configuration incomplete' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    })

    // Verify the user making the request
    const { data: { user }, error: authError } = await supabase.auth.getUser(token)
    
    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Check if user is SUPER ADMIN (only super_admin can delete users globally)
    const superAdmin = await isSuperAdmin(supabaseUrl, supabaseServiceKey, user.id)
    
    if (!superAdmin) {
      console.error('Access denied: User is not super_admin')
      return new Response(
        JSON.stringify({ error: 'Forbidden: Super Admin access required' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const body = await req.json()
    
    if (!body.userId) {
      return new Response(
        JSON.stringify({ error: 'ID пользователя обязателен' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const userIdToDelete = body.userId
    console.log('Super admin deleting user:', userIdToDelete)

    // Prevent self-deletion
    if (userIdToDelete === user.id) {
      return new Response(
        JSON.stringify({ error: 'Нельзя удалить самого себя' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Step 1: Delete from workspace_members
    const { error: workspaceMembersError } = await supabase
      .from('workspace_members')
      .delete()
      .eq('user_id', userIdToDelete)
    
    if (workspaceMembersError) {
      console.log('Warning: Error deleting workspace_members:', workspaceMembersError.message)
    } else {
      console.log('Deleted workspace_members for user:', userIdToDelete)
    }

    // Step 2: Delete from user_roles
    const { error: userRolesError } = await supabase
      .from('user_roles')
      .delete()
      .eq('user_id', userIdToDelete)
    
    if (userRolesError) {
      console.log('Warning: Error deleting user_roles:', userRolesError.message)
    } else {
      console.log('Deleted user_roles for user:', userIdToDelete)
    }

    // Step 3: Delete from profiles
    const { error: profilesError } = await supabase
      .from('profiles')
      .delete()
      .eq('user_id', userIdToDelete)
    
    if (profilesError) {
      console.log('Warning: Error deleting profiles:', profilesError.message)
    } else {
      console.log('Deleted profiles for user:', userIdToDelete)
    }

    // Step 4: Delete from auth.users
    const { error: deleteError } = await supabase.auth.admin.deleteUser(userIdToDelete)

    if (deleteError) {
      // If user already deleted from auth.users but we cleaned up related tables, consider it success
      if (deleteError.message?.includes('User not found')) {
        console.log('User already deleted from auth.users, but related data cleaned up')
        return new Response(
          JSON.stringify({ 
            message: 'Данные пользователя успешно удалены',
            deletedUserId: userIdToDelete
          }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }
      
      console.error('Delete error:', deleteError)
      return new Response(
        JSON.stringify({ error: 'Не удалось удалить пользователя: ' + deleteError.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    console.log('User deleted successfully:', userIdToDelete)

    return new Response(
      JSON.stringify({ 
        message: 'Пользователь успешно удален',
        deletedUserId: userIdToDelete
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (error) {
    console.error('ERROR:', error)
    return new Response(
      JSON.stringify({ 
        error: 'Ошибка функции: ' + (error instanceof Error ? error.message : String(error))
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})

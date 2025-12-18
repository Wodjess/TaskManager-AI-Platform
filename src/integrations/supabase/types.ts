export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "13.0.4"
  }
  public: {
    Tables: {
      ai_model_settings: {
        Row: {
          action_key: string
          action_name: string
          api_endpoint: string
          api_provider: string
          created_at: string
          id: string
          model_name: string
          updated_at: string
          workspace_id: string | null
        }
        Insert: {
          action_key: string
          action_name: string
          api_endpoint?: string
          api_provider?: string
          created_at?: string
          id?: string
          model_name: string
          updated_at?: string
          workspace_id?: string | null
        }
        Update: {
          action_key?: string
          action_name?: string
          api_endpoint?: string
          api_provider?: string
          created_at?: string
          id?: string
          model_name?: string
          updated_at?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ai_model_settings_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_writer_settings: {
        Row: {
          created_at: string | null
          days_period: number
          enabled: boolean
          id: string
          updated_at: string | null
          workspace_id: string | null
        }
        Insert: {
          created_at?: string | null
          days_period?: number
          enabled?: boolean
          id?: string
          updated_at?: string | null
          workspace_id?: string | null
        }
        Update: {
          created_at?: string | null
          days_period?: number
          enabled?: boolean
          id?: string
          updated_at?: string | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ai_writer_settings_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_summaries: {
        Row: {
          created_at: string | null
          date: string
          id: string
          summary_data: Json
          updated_at: string | null
          workspace_id: string | null
        }
        Insert: {
          created_at?: string | null
          date: string
          id?: string
          summary_data: Json
          updated_at?: string | null
          workspace_id?: string | null
        }
        Update: {
          created_at?: string | null
          date?: string
          id?: string
          summary_data?: Json
          updated_at?: string | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "daily_summaries_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      documentation_embeddings: {
        Row: {
          content: string
          created_at: string
          embedding: string
          file_path: string
          file_sha: string
          id: string
          updated_at: string
          workspace_id: string | null
        }
        Insert: {
          content: string
          created_at?: string
          embedding: string
          file_path: string
          file_sha: string
          id?: string
          updated_at?: string
          workspace_id?: string | null
        }
        Update: {
          content?: string
          created_at?: string
          embedding?: string
          file_path?: string
          file_sha?: string
          id?: string
          updated_at?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "documentation_embeddings_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      documentation_queue: {
        Row: {
          branch_name: string
          commit_sha: string | null
          completed_at: string | null
          created_at: string
          error_message: string | null
          file_content: string | null
          file_path: string
          id: string
          job_id: string
          repo_name: string
          started_at: string | null
          status: string
          workspace_id: string | null
        }
        Insert: {
          branch_name: string
          commit_sha?: string | null
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          file_content?: string | null
          file_path: string
          id?: string
          job_id: string
          repo_name: string
          started_at?: string | null
          status?: string
          workspace_id?: string | null
        }
        Update: {
          branch_name?: string
          commit_sha?: string | null
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          file_content?: string | null
          file_path?: string
          id?: string
          job_id?: string
          repo_name?: string
          started_at?: string | null
          status?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "documentation_queue_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      documentation_updates: {
        Row: {
          created_at: string
          current_file: string | null
          details: Json | null
          files_error: number
          files_processed: number
          files_success: number
          id: string
          run_date: string
          status: string | null
          total_files: number | null
          workspace_id: string | null
        }
        Insert: {
          created_at?: string
          current_file?: string | null
          details?: Json | null
          files_error?: number
          files_processed?: number
          files_success?: number
          id?: string
          run_date?: string
          status?: string | null
          total_files?: number | null
          workspace_id?: string | null
        }
        Update: {
          created_at?: string
          current_file?: string | null
          details?: Json | null
          files_error?: number
          files_processed?: number
          files_success?: number
          id?: string
          run_date?: string
          status?: string | null
          total_files?: number | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "documentation_updates_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          created_at: string
          email: string
          expires_at: string | null
          id: string
          invited_by: string
          role: Database["public"]["Enums"]["app_role"]
          used_at: string | null
          workspace_id: string
        }
        Insert: {
          created_at?: string
          email: string
          expires_at?: string | null
          id?: string
          invited_by: string
          role?: Database["public"]["Enums"]["app_role"]
          used_at?: string | null
          workspace_id: string
        }
        Update: {
          created_at?: string
          email?: string
          expires_at?: string | null
          id?: string
          invited_by?: string
          role?: Database["public"]["Enums"]["app_role"]
          used_at?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitations_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      kpi_settings: {
        Row: {
          created_at: string
          hours_multiplier: number
          id: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          hours_multiplier?: number
          id?: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          hours_multiplier?: number
          id?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kpi_settings_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          auto_time_enabled: boolean
          bonus_percentage: number | null
          created_at: string
          full_name: string | null
          gitlab_username: string | null
          id: string
          penalty_percentage: number | null
          safety_score: number | null
          safety_score_last_updated: string | null
          salary: number | null
          updated_at: string
          user_id: string
          username: string | null
        }
        Insert: {
          auto_time_enabled?: boolean
          bonus_percentage?: number | null
          created_at?: string
          full_name?: string | null
          gitlab_username?: string | null
          id?: string
          penalty_percentage?: number | null
          safety_score?: number | null
          safety_score_last_updated?: string | null
          salary?: number | null
          updated_at?: string
          user_id: string
          username?: string | null
        }
        Update: {
          auto_time_enabled?: boolean
          bonus_percentage?: number | null
          created_at?: string
          full_name?: string | null
          gitlab_username?: string | null
          id?: string
          penalty_percentage?: number | null
          safety_score?: number | null
          safety_score_last_updated?: string | null
          salary?: number | null
          updated_at?: string
          user_id?: string
          username?: string | null
        }
        Relationships: []
      }
      tasks: {
        Row: {
          ai_full_response: Json | null
          ai_reasoning_summary: Json | null
          ai_verification_context: string | null
          assigned_by: string
          assigned_to: string | null
          branch: string | null
          canvas_edges: Json | null
          canvas_nodes: Json | null
          code_review_passed: boolean | null
          commit_sha: string | null
          completed_at: string | null
          created_at: string
          deadline: string | null
          description: string | null
          estimated_hours: number | null
          github_repo: string | null
          id: string
          last_ai_verification_at: string | null
          last_ai_verification_by: string | null
          priority: number
          status: string
          title: string
          updated_at: string
          verification_history: Json | null
          workspace_id: string | null
        }
        Insert: {
          ai_full_response?: Json | null
          ai_reasoning_summary?: Json | null
          ai_verification_context?: string | null
          assigned_by: string
          assigned_to?: string | null
          branch?: string | null
          canvas_edges?: Json | null
          canvas_nodes?: Json | null
          code_review_passed?: boolean | null
          commit_sha?: string | null
          completed_at?: string | null
          created_at?: string
          deadline?: string | null
          description?: string | null
          estimated_hours?: number | null
          github_repo?: string | null
          id?: string
          last_ai_verification_at?: string | null
          last_ai_verification_by?: string | null
          priority?: number
          status?: string
          title: string
          updated_at?: string
          verification_history?: Json | null
          workspace_id?: string | null
        }
        Update: {
          ai_full_response?: Json | null
          ai_reasoning_summary?: Json | null
          ai_verification_context?: string | null
          assigned_by?: string
          assigned_to?: string | null
          branch?: string | null
          canvas_edges?: Json | null
          canvas_nodes?: Json | null
          code_review_passed?: boolean | null
          commit_sha?: string | null
          completed_at?: string | null
          created_at?: string
          deadline?: string | null
          description?: string | null
          estimated_hours?: number | null
          github_repo?: string | null
          id?: string
          last_ai_verification_at?: string | null
          last_ai_verification_by?: string | null
          priority?: number
          status?: string
          title?: string
          updated_at?: string
          verification_history?: Json | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tasks_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      token_usage_logs: {
        Row: {
          action_key: string
          completion_tokens: number | null
          created_at: string
          id: string
          model_name: string
          prompt_tokens: number | null
          total_tokens: number | null
          workspace_id: string | null
        }
        Insert: {
          action_key: string
          completion_tokens?: number | null
          created_at?: string
          id?: string
          model_name: string
          prompt_tokens?: number | null
          total_tokens?: number | null
          workspace_id?: string | null
        }
        Update: {
          action_key?: string
          completion_tokens?: number | null
          created_at?: string
          id?: string
          model_name?: string
          prompt_tokens?: number | null
          total_tokens?: number | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "token_usage_logs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      verification_jobs: {
        Row: {
          commit_sha: string
          completed_at: string | null
          created_at: string
          error_message: string | null
          id: string
          repo: string
          result: Json | null
          status: string
          task_description: string
          task_id: string | null
          updated_at: string
        }
        Insert: {
          commit_sha: string
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          id?: string
          repo: string
          result?: Json | null
          status?: string
          task_description: string
          task_id?: string | null
          updated_at?: string
        }
        Update: {
          commit_sha?: string
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          id?: string
          repo?: string
          result?: Json | null
          status?: string
          task_description?: string
          task_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "verification_jobs_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_members: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_secrets: {
        Row: {
          created_at: string
          id: string
          secret_key: string
          secret_value: string
          updated_at: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          secret_key: string
          secret_value: string
          updated_at?: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          id?: string
          secret_key?: string
          secret_value?: string
          updated_at?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_secrets_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          created_by: string
          description: string | null
          id: string
          is_active: boolean
          name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          description?: string | null
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          description?: string | null
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      check_invitation_exists: {
        Args: { check_email: string }
        Returns: boolean
      }
      check_user_can_be_invited: {
        Args: { check_email: string }
        Returns: Json
      }
      get_hours_multiplier:
        | { Args: never; Returns: number }
        | { Args: { _workspace_id?: string }; Returns: number }
      get_user_workspaces: { Args: { _user_id?: string }; Returns: string[] }
      has_role:
        | {
            Args: {
              _role: Database["public"]["Enums"]["app_role"]
              _user_id: string
            }
            Returns: boolean
          }
        | {
            Args: {
              _role: Database["public"]["Enums"]["app_role"]
              _user_id: string
              _workspace_id?: string
            }
            Returns: boolean
          }
      increment_monthly_safety_scores: { Args: never; Returns: undefined }
      is_admin: { Args: { _user_id?: string }; Returns: boolean }
      is_super_admin: { Args: { _user_id?: string }; Returns: boolean }
      is_workspace_admin: {
        Args: { _user_id: string; _workspace_id: string }
        Returns: boolean
      }
      is_workspace_member: {
        Args: { _user_id: string; _workspace_id: string }
        Returns: boolean
      }
      match_documents:
        | {
            Args: {
              match_count?: number
              match_threshold?: number
              query_embedding: string
            }
            Returns: {
              content: string
              file_path: string
              similarity: number
            }[]
          }
        | {
            Args: {
              match_count?: number
              match_threshold?: number
              query_embedding_text: string
            }
            Returns: {
              content: string
              file_path: string
              similarity: number
            }[]
          }
        | {
            Args: {
              match_count?: number
              match_threshold?: number
              p_workspace_id?: string
              query_embedding_text: string
            }
            Returns: {
              content: string
              file_path: string
              similarity: number
            }[]
          }
      run_auto_time_all_workspaces: { Args: never; Returns: undefined }
      run_daily_summary_all_workspaces: { Args: never; Returns: undefined }
      update_ai_writer_cron: {
        Args: { is_enabled: boolean; new_days: number }
        Returns: undefined
      }
    }
    Enums: {
      app_role:
        | "admin"
        | "user"
        | "super_admin"
        | "workspace_admin"
        | "workspace_user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: [
        "admin",
        "user",
        "super_admin",
        "workspace_admin",
        "workspace_user",
      ],
    },
  },
} as const

/**
 * Database types for the Muda Group Supabase schema.
 * GENERATED from supabase/migrations via local introspection (scripts: see SUPABASE_SETUP.md section 9).
 * Regenerate against your real project with:  npx supabase gen types typescript --project-id <ref> > types/database.ts
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  public: {
    Tables: {
      app_users: {
        Row: {
          id: string
          auth_user_id: string | null
          email: string
          name: string
          full_name: string
          avatar_url: string
          employee_id: string
          bio: string
          role: string
          portal_role_id: string
          client_id: string
          client_ids: Json
          brand: string | null
          brands: Json
          position_title: string | null
          wa_number: string
          allowed_submenus: Json
          active: boolean
          version: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          auth_user_id?: string | null
          email: string
          name: string
          full_name?: string
          avatar_url?: string
          employee_id?: string
          bio?: string
          role: string
          portal_role_id?: string
          client_id?: string
          client_ids?: Json
          brand?: string | null
          brands?: Json
          position_title?: string | null
          wa_number?: string
          allowed_submenus?: Json
          active?: boolean
          version?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          auth_user_id?: string | null
          email?: string
          name?: string
          full_name?: string
          avatar_url?: string
          employee_id?: string
          bio?: string
          role?: string
          portal_role_id?: string
          client_id?: string
          client_ids?: Json
          brand?: string | null
          brands?: Json
          position_title?: string | null
          wa_number?: string
          allowed_submenus?: Json
          active?: boolean
          version?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      user_clients: {
        Row: {
          id: string
          user_id: string
          client_id: string
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          client_id: string
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          client_id?: string
          created_at?: string
        }
        Relationships: []
      }
      client_incidents: {
        Row: {
          id: string
          client_id: string
          brand: string
          pic_email: string
          session_id: string
          category: string
          platform: string
          platforms: Json
          session_date: string | null
          analysis: string
          evidence_url: string
          severity: string
          status: string
          handover_requested: boolean
          handover_approved_by_client: boolean
          client_handover_feedback: string
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          client_id?: string
          brand: string
          pic_email?: string
          session_id?: string
          category?: string
          platform?: string
          platforms?: Json
          session_date?: string | null
          analysis?: string
          evidence_url?: string
          severity?: string
          status?: string
          handover_requested?: boolean
          handover_approved_by_client?: boolean
          client_handover_feedback?: string
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          client_id?: string
          brand?: string
          pic_email?: string
          session_id?: string
          category?: string
          platform?: string
          platforms?: Json
          session_date?: string | null
          analysis?: string
          evidence_url?: string
          severity?: string
          status?: string
          handover_requested?: boolean
          handover_approved_by_client?: boolean
          client_handover_feedback?: string
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      client_monitoring: {
        Row: {
          id: string
          client_id: string
          brand: string
          metric_name: string
          metric_value: string
          mon_date: string
          source: string
          pic_email: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          client_id?: string
          brand: string
          metric_name: string
          metric_value?: string
          mon_date?: string
          source?: string
          pic_email?: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          client_id?: string
          brand?: string
          metric_name?: string
          metric_value?: string
          mon_date?: string
          source?: string
          pic_email?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      client_recommendations: {
        Row: {
          id: string
          client_id: string
          brand: string
          recommendation: string
          rec_date: string
          source: string
          pic_email: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          client_id?: string
          brand: string
          recommendation: string
          rec_date?: string
          source?: string
          pic_email?: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          client_id?: string
          brand?: string
          recommendation?: string
          rec_date?: string
          source?: string
          pic_email?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      clients: {
        Row: {
          id: string
          name: string
          email: string
          phone: string
          wa_number: string
          status: string
          service_scopes: Json
          address: string
          pic_contact: string
          brand_notes: string
          operational_details: string
          payroll_budget: number
          payroll_acc_status: boolean
          payroll_acc_by: string | null
          payroll_acc_at: string | null
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          name: string
          email?: string
          phone?: string
          wa_number?: string
          status?: string
          service_scopes?: Json
          address?: string
          pic_contact?: string
          brand_notes?: string
          operational_details?: string
          payroll_budget?: number
          payroll_acc_status?: boolean
          payroll_acc_by?: string | null
          payroll_acc_at?: string | null
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          name?: string
          email?: string
          phone?: string
          wa_number?: string
          status?: string
          service_scopes?: Json
          address?: string
          pic_contact?: string
          brand_notes?: string
          operational_details?: string
          payroll_budget?: number
          payroll_acc_status?: boolean
          payroll_acc_by?: string | null
          payroll_acc_at?: string | null
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      contact_inquiries: {
        Row: {
          id: string
          name: string
          email: string
          service: string | null
          message: string
          created_at: string
        }
        Insert: {
          id?: string
          name: string
          email: string
          service?: string | null
          message: string
          created_at?: string
        }
        Update: {
          id?: string
          name?: string
          email?: string
          service?: string | null
          message?: string
          created_at?: string
        }
        Relationships: []
      }
      content_calendar: {
        Row: {
          id: string
          brand: string
          date: string
          deadline: string | null
          time: string
          platform: string
          platforms: Json
          content_pillar: string
          content_type: string
          title: string
          concept: string
          concept_flow: string
          manager_reference: string
          status: string
          caption: string
          hashtags: string
          reference_link: string
          reference_media_url: string
          pic_email: string
          owner_id: string | null
          thumbnail_url: string | null
          hd_file_url: string | null
          client_feedback_email: string | null
          client_feedback_brand: string | null
          client_revision_note: string | null
          client_feedback_note: string | null
          client_feedback_at: string | null
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          brand: string
          date: string
          deadline?: string | null
          time?: string
          platform?: string
          platforms?: Json
          content_pillar?: string
          content_type?: string
          title: string
          concept?: string
          concept_flow?: string
          manager_reference?: string
          status?: string
          caption?: string
          hashtags?: string
          reference_link?: string
          reference_media_url?: string
          pic_email: string
          owner_id?: string | null
          thumbnail_url?: string | null
          hd_file_url?: string | null
          client_feedback_email?: string | null
          client_feedback_brand?: string | null
          client_revision_note?: string | null
          client_feedback_note?: string | null
          client_feedback_at?: string | null
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          brand?: string
          date?: string
          deadline?: string | null
          time?: string
          platform?: string
          platforms?: Json
          content_pillar?: string
          content_type?: string
          title?: string
          concept?: string
          concept_flow?: string
          manager_reference?: string
          status?: string
          caption?: string
          hashtags?: string
          reference_link?: string
          reference_media_url?: string
          pic_email?: string
          owner_id?: string | null
          thumbnail_url?: string | null
          hd_file_url?: string | null
          client_feedback_email?: string | null
          client_feedback_brand?: string | null
          client_revision_note?: string | null
          client_feedback_note?: string | null
          client_feedback_at?: string | null
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      document_settings: {
        Row: {
          id: string
          company_name: string
          letterhead_logo_url: string
          address: string
          contact_line: string
          updated_by: string | null
          updated_at: string
        }
        Insert: {
          id?: string
          company_name?: string
          letterhead_logo_url?: string
          address?: string
          contact_line?: string
          updated_by?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          company_name?: string
          letterhead_logo_url?: string
          address?: string
          contact_line?: string
          updated_by?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      document_validations: {
        Row: {
          id: string
          doc_id: string
          doc_type: string
          doc_title: string
          doc_number: string
          signer_name: string
          signer_role: string
          signer_email: string
          signature_data_url: string
          verification_hash: string
          status: string
          note: string
          validated_at: string
        }
        Insert: {
          id: string
          doc_id?: string
          doc_type?: string
          doc_title: string
          doc_number?: string
          signer_name: string
          signer_role?: string
          signer_email?: string
          signature_data_url: string
          verification_hash: string
          status?: string
          note?: string
          validated_at?: string
        }
        Update: {
          id?: string
          doc_id?: string
          doc_type?: string
          doc_title?: string
          doc_number?: string
          signer_name?: string
          signer_role?: string
          signer_email?: string
          signature_data_url?: string
          verification_hash?: string
          status?: string
          note?: string
          validated_at?: string
        }
        Relationships: []
      }
      finance_records: {
        Row: {
          id: string
          record_type: string
          brand: string
          category: string
          title: string
          amount: number
          date: string
          status: string
          pic_email: string
          notes: string
          payload: Json
          created_by: string | null
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          record_type?: string
          brand?: string
          category?: string
          title: string
          amount?: number
          date?: string
          status?: string
          pic_email?: string
          notes?: string
          payload?: Json
          created_by?: string | null
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          record_type?: string
          brand?: string
          category?: string
          title?: string
          amount?: number
          date?: string
          status?: string
          pic_email?: string
          notes?: string
          payload?: Json
          created_by?: string | null
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      kol_details: {
        Row: {
          id: string
          campaign_id: string
          brand: string
          kol_name: string
          platform: string
          platforms: Json
          profile_link: string
          contact_number: string
          fee: number
          status: string
          pic_email: string
          notes: string
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          campaign_id?: string
          brand?: string
          kol_name: string
          platform?: string
          profile_link?: string
          contact_number?: string
          fee?: number
          status?: string
          pic_email?: string
          notes?: string
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          campaign_id?: string
          brand?: string
          kol_name?: string
          platform?: string
          platforms?: Json
          profile_link?: string
          contact_number?: string
          fee?: number
          status?: string
          pic_email?: string
          notes?: string
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      landing_portfolios: {
        Row: {
          id: string
          client_name: string
          category: string
          title: string
          summary: string
          image_url: string
          href: string
          external_url: string
          metrics_highlight: string
          sort_order: number
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          client_name: string
          category?: string
          title: string
          summary?: string
          image_url?: string
          href?: string
          external_url?: string
          metrics_highlight?: string
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          client_name?: string
          category?: string
          title?: string
          summary?: string
          image_url?: string
          href?: string
          external_url?: string
          metrics_highlight?: string
          sort_order?: number
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      media_assets: {
        Row: {
          id: string
          collection: string
          brand: string
          title: string
          platform: string
          platforms: Json
          kind: string
          pic_email: string
          owner_id: string | null
          thumbnail_url: string | null
          hd_file_url: string | null
          storage_path: string | null
          size_bytes: number
          annual_refresh_acc: boolean
          annual_refresh_acc_by: string | null
          annual_refresh_acc_at: string | null
          has_signature: boolean
          signature_hash: string
          signature_signer: string
          signature_role: string
          signature_qr_payload: string
          signature_data_url: string
          signature_validated_at: string | null
          payload: Json
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          collection?: string
          brand: string
          title: string
          kind?: string
          pic_email: string
          owner_id?: string | null
          thumbnail_url?: string | null
          hd_file_url?: string | null
          storage_path?: string | null
          size_bytes?: number
          annual_refresh_acc?: boolean
          annual_refresh_acc_by?: string | null
          annual_refresh_acc_at?: string | null
          has_signature?: boolean
          signature_hash?: string
          signature_signer?: string
          signature_role?: string
          signature_qr_payload?: string
          signature_data_url?: string
          signature_validated_at?: string | null
          payload?: Json
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          collection?: string
          brand?: string
          title?: string
          platform?: string
          platforms?: Json
          kind?: string
          pic_email?: string
          owner_id?: string | null
          thumbnail_url?: string | null
          hd_file_url?: string | null
          storage_path?: string | null
          size_bytes?: number
          annual_refresh_acc?: boolean
          annual_refresh_acc_by?: string | null
          annual_refresh_acc_at?: string | null
          has_signature?: boolean
          signature_hash?: string
          signature_signer?: string
          signature_role?: string
          signature_qr_payload?: string
          signature_data_url?: string
          signature_validated_at?: string | null
          payload?: Json
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      portal_records: {
        Row: {
          id: string
          scope: string
          pic_email: string | null
          brand: string | null
          payload: Json
          updated_by: string | null
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          scope: string
          pic_email?: string | null
          brand?: string | null
          payload?: Json
          updated_by?: string | null
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          scope?: string
          pic_email?: string | null
          brand?: string | null
          payload?: Json
          updated_by?: string | null
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      server_state: {
        Row: {
          key: string
          value: Json
          updated_by: string | null
          version: number
          created_at: string
          updated_at: string
        }
        Insert: {
          key: string
          value?: Json
          updated_by?: string | null
          version?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          key?: string
          value?: Json
          updated_by?: string | null
          version?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      subsidiaries: {
        Row: {
          id: string
          name: string
          mark: string
          logo_url: string
          dark_badge: boolean
          description: string
          href: string
          link_label: string
          is_external: boolean
          is_active: boolean
          sort_order: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          name: string
          mark?: string
          logo_url?: string
          dark_badge?: boolean
          description?: string
          href?: string
          link_label?: string
          is_external?: boolean
          is_active?: boolean
          sort_order?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          name?: string
          mark?: string
          logo_url?: string
          dark_badge?: boolean
          description?: string
          href?: string
          link_label?: string
          is_external?: boolean
          is_active?: boolean
          sort_order?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      system_configs: {
        Row: {
          key: string
          value: Json
          updated_by: string | null
          updated_at: string
        }
        Insert: {
          key: string
          value?: Json
          updated_by?: string | null
          updated_at?: string
        }
        Update: {
          key?: string
          value?: Json
          updated_by?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      user_signatures: {
        Row: {
          id: string
          owner_email: string
          label: string
          signer_name: string
          signer_role: string
          signature_data_url: string
          is_default: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          owner_email: string
          label?: string
          signer_name?: string
          signer_role?: string
          signature_data_url: string
          is_default?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          owner_email?: string
          label?: string
          signer_name?: string
          signer_role?: string
          signature_data_url?: string
          is_default?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      visit_schedules: {
        Row: {
          id: string
          visit_date: string
          visit_time: string
          brand: string
          client_id: string
          location: string
          pic_name: string
          pic_email: string
          purpose: string
          status: string
          notes: string
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          visit_date: string
          visit_time?: string
          brand: string
          client_id?: string
          location?: string
          pic_name?: string
          pic_email?: string
          purpose?: string
          status?: string
          notes?: string
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          visit_date?: string
          visit_time?: string
          brand?: string
          client_id?: string
          location?: string
          pic_name?: string
          pic_email?: string
          purpose?: string
          status?: string
          notes?: string
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      workspace_chats: {
        Row: {
          id: string
          room_id: string
          sender_email: string
          sender_name: string
          sender_role: string
          avatar_url: string
          message: string
          attachment_url: string
          mentions: Json
          is_edited: boolean
          created_at: string
          updated_at: string
          version: number
        }
        Insert: {
          id: string
          room_id?: string
          sender_email: string
          sender_name: string
          sender_role?: string
          avatar_url?: string
          message: string
          attachment_url?: string
          mentions?: Json
          is_edited?: boolean
          created_at?: string
          updated_at?: string
          version?: number
        }
        Update: {
          id?: string
          room_id?: string
          sender_email?: string
          sender_name?: string
          sender_role?: string
          avatar_url?: string
          message?: string
          attachment_url?: string
          mentions?: Json
          is_edited?: boolean
          created_at?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
    }
    Views: { [_ in never]: never }
    Functions: {
      is_super_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_active_app_user: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_active_staff: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_client_user: { Args: Record<PropertyKey, never>; Returns: boolean }
      current_client_brand: { Args: Record<PropertyKey, never>; Returns: string }
      current_client_id: { Args: Record<PropertyKey, never>; Returns: string }
      user_assigned_client_ids: { Args: Record<PropertyKey, never>; Returns: string[] }
      user_assigned_brands: { Args: Record<PropertyKey, never>; Returns: string[] }
      can_access_brand: { Args: { target_brand: string; target_client_id?: string }; Returns: boolean }
      is_super_admin_or_secretary: { Args: Record<PropertyKey, never>; Returns: boolean }
    }
    Enums: { [_ in never]: never }
    CompositeTypes: { [_ in never]: never }
  }
}

type PublicSchema = Database['public']
export type Tables<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Row']
export type TablesInsert<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Insert']
export type TablesUpdate<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Update']


import "dotenv/config";
import express from "express";
import { createClient } from "@supabase/supabase-js";

const app = express();
const PORT = process.env.API_PORT || 4000;

app.use(express.json());

// Supabase connection using the public publishable key.
// Never use the service_role key here.
const supabaseUrl = process.env.VITE_SUPABASE_URL;
const supabaseKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Supabase URL or publishable key is missing in .env");
}

const supabase = createClient(supabaseUrl, supabaseKey);

// Tenant Resolution Middleware
async function resolveTenant(req, res, next) {
  try {
    const hostname = req.hostname.toLowerCase();
    let tenantDomain = null;

    // Local development:
    // demo-technologies.localhost
    if (hostname.endsWith(".localhost")) {
      const tenantSlug = hostname.replace(".localhost", "");

      if (!tenantSlug || tenantSlug.includes(".")) {
        return res.status(400).json({
          success: false,
          message: "Invalid local tenant hostname"
        });
      }

      // Resolve local hostname against its verified database domain.
      tenantDomain = `${tenantSlug}.tenantos.app`;
    }

    // Production domain
    else if (hostname.endsWith(".tenantos.app")) {
      tenantDomain = hostname;
    }

    if (!tenantDomain) {
      return res.status(400).json({
        success: false,
        message: "Tenant subdomain is missing or invalid"
      });
    }

    // Fetch tenant from Supabase RPC
    const { data, error } = await supabase.rpc(
      "get_public_tenant_by_domain",
      { p_domain: tenantDomain }
    );

    if (error) {
      console.error("Tenant lookup error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Unable to resolve tenant"
      });
    }

    const tenant = data?.[0];

    if (!tenant) {
      return res.status(404).json({
        success: false,
        message: "Tenant not found"
      });
    }

    if (tenant.workspace_status !== "active") {
      return res.status(403).json({
        success: false,
        message: "This tenant workspace is inactive"
      });
    }

    req.tenant = {
      id: tenant.workspace_id,
      name: tenant.company_name,
      slug: tenant.tenant_slug,
      domain: tenantDomain
    };

    next();
  } catch (error) {
    console.error("Tenant middleware error:", error);

    return res.status(500).json({
      success: false,
      message: "Internal server error"
    });
  }
}

// Health check
app.get("/health", (req, res) => {
  res.json({
    success: true,
    message: "TenantOS Express API is running",
    status: "healthy"
  });
});

// Tenant test endpoint
app.get("/api/tenant", resolveTenant, (req, res) => {
  res.json({
    success: true,
    message: "Tenant resolved successfully from Supabase",
    tenant: req.tenant
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`TenantOS API running at http://localhost:${PORT}`);
});

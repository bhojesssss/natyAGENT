// NATY service catalogue (CLAUDE.md §2). Ids are stored in
// lead_analyses.recommended_services; descriptions guide the AI.
export const NATY_SERVICES = [
  { id: 'company_profile_website', name: 'Company Profile Website', description: 'Informational website presenting the company, its services, team and contact details.' },
  { id: 'landing_page', name: 'Landing Page', description: 'A single focused page for a campaign, product or lead capture.' },
  { id: 'business_website', name: 'Business Website', description: 'Multi-page website with service pages, content and enquiry or booking flows.' },
  { id: 'interactive_website', name: 'Interactive Website', description: 'Website with rich interactive features such as calculators, configurators or member areas.' },
  { id: 'ecommerce_website', name: 'E-commerce Website', description: 'Online store with catalogue, cart, payments and order management.' },
  { id: 'custom_web_application', name: 'Custom Web Application', description: 'Tailored web software for a specific process, e.g. online booking, quoting or a client portal.' },
  { id: 'saas_application', name: 'SaaS Application', description: 'A multi-customer software product sold as a subscription.' },
  { id: 'business_dashboard', name: 'Business Dashboard', description: 'Reporting and analytics dashboards over business data.' },
  { id: 'internal_management_system', name: 'Internal Management System', description: 'Back-office systems such as inventory, scheduling, HR or customer and patient records.' },
  { id: 'custom_software', name: 'Custom Software Solution', description: 'Other bespoke software, integrations and automation.' },
];

export const NATY_SERVICE_IDS = NATY_SERVICES.map((service) => service.id);

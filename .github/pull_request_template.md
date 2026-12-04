## Summary
- Describe the travel/booking change and which Assessment(s) (A01-A15) it touches.

## Consistency & Security Checklist
- [ ] Server-side RBAC / ownership verified (`traveler`, `property_manager`, `support_agent`, `platform_admin`)
- [ ] Inventory transactions use ascending `stay_date` locking and never violate `reserved_units + held_units <= total_units`
- [ ] No secrets, stack traces, or real PII committed or logged
- [ ] Automated tests updated and passing (`pytest`, `backend npm test`, `web typecheck & build`)

import { NavLink } from "react-router-dom";
import { Glyph } from "./Glyph";

export function ReviewTabs() {
  return (
    <nav className="review-tabs" aria-label="Loại duyệt">
      <NavLink to="/approvals"><Glyph name="ShieldCheck" /> Lệnh</NavLink>
      <NavLink to="/mockups"><Glyph name="Images" /> Mockup</NavLink>
    </nav>
  );
}

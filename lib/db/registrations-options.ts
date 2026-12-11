export const GENDER_OPTIONS = ["Woman", "Man", "Non-binary", "Self-describe", "Prefer not to say"];

export const ETHNICITY_OPTIONS = [
  "American Indian or Alaska Native",
  "Asian",
  "Black or African American",
  "Hispanic or Latino/a/x",
  "Middle Eastern or North African",
  "Native Hawaiian or Other Pacific Islander",
  "White",
  "Multiracial",
  "Self-describe",
  "Prefer not to say",
];

export const STUDY_LEVELS = [
  "Less than Secondary / High School",
  "Secondary / High School",
  "Undergraduate University (2 year - community college or similar)",
  "Undergraduate University (3+ year)",
  "Graduate University (Masters, Professional, Doctoral, etc)",
  "Code School / Bootcamp",
  "Other Vocational / Trade Program or Apprenticeship",
  "Post Doctorate",
  "Other",
  "I'm not currently a student",
  "Prefer not to answer",
];

export const TSHIRT_SIZES = ["XS", "S", "M", "L", "XL", "2XL", "3XL"];

export const FOOD_PREFERENCES = [
  "No restrictions",
  "Vegetarian",
  "Vegan",
  "Pescatarian",
  "Gluten-free / Celiac",
  "Dairy-free",
  "Halal",
  "Kosher",
  "Other",
];

export const HACKATHON_OPTIONS = ["0", "1-5", "5-10", "10+"];

export const GRADUATION_YEARS = [
  "Already graduated",
  "2026",
  "2027",
  "2028",
  "2029",
  "2030",
  "2031",
  "2032",
];

// Shorter names for long answers, so chart legends stay readable
export const SHORT_LABELS: Record<string, string> = {
  "Less than Secondary / High School": "Less than high school",
  "Secondary / High School": "High school",
  "Undergraduate University (2 year - community college or similar)": "Undergrad (2-year)",
  "Undergraduate University (3+ year)": "Undergrad (3+ year)",
  "Graduate University (Masters, Professional, Doctoral, etc)": "Graduate",
  "Code School / Bootcamp": "Code school / bootcamp",
  "Other Vocational / Trade Program or Apprenticeship": "Vocational / trade",
  "Post Doctorate": "Post-doctorate",
  "I'm not currently a student": "Not a student",
  "American Indian or Alaska Native": "American Indian / Alaska Native",
  "Black or African American": "Black / African American",
  "Hispanic or Latino/a/x": "Hispanic / Latino/a/x",
  "Middle Eastern or North African": "Middle Eastern / N. African",
  "Native Hawaiian or Other Pacific Islander": "Native Hawaiian / Pacific Islander",
};
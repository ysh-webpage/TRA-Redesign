import {
  discountRatio,
  estimateDiscountedPrice,
  formatDiscountZh,
} from "@/lib/traClient";

export interface FormattedDiscountTag {
  type: "EARLY_BIRD" | "COLLEGE_STUDENT";
  label: string;
  rateText: string;
  estimatedPrice: number | null;
  fullText: string;
  color: string;
  icon: string;
}

export function buildDiscountTag(
  type: "EARLY_BIRD" | "COLLEGE_STUDENT",
  rate: number | null | undefined,
  adultPrice?: number | null,
): FormattedDiscountTag {
  const isCollege = type === "COLLEGE_STUDENT";
  const label = isCollege ? "大學生" : "早鳥";
  const rateText = formatDiscountZh(rate);
  const est = estimateDiscountedPrice(adultPrice, rate);
  const parts = [label];
  if (rateText) {
    parts.push(rateText);
  }
  const priceSuffix = est !== null ? `(約${est}元)` : "";
  return {
    type,
    label,
    rateText,
    estimatedPrice: est,
    fullText: `${parts.join("")}${priceSuffix}`,
    color: isCollege ? "info" : "warning",
    icon: isCollege ? "mdi-school" : "mdi-weather-sunset-up",
  };
}

export function extractSeatDiscountTags(item: Record<string, unknown>): FormattedDiscountTag[] {
  const tags: FormattedDiscountTag[] = [];
  const price = typeof item.adultTktPrice === "number" ? item.adultTktPrice : null;

  const earlyRate = typeof item.earlyBirdTktDis === "number" ? item.earlyBirdTktDis : null;
  if (item.earlyBirdTkt || discountRatio(earlyRate) !== null) {
    tags.push(buildDiscountTag("EARLY_BIRD", earlyRate, price));
  }

  const collegeRate =
    typeof item.collegeStudentTktDis === "number" ? item.collegeStudentTktDis : null;
  if (item.collegeStudentTKt || discountRatio(collegeRate) !== null) {
    tags.push(buildDiscountTag("COLLEGE_STUDENT", collegeRate, price));
  }

  return tags;
}

export function extractDiscountMapTags(
  discountInfoMap: unknown,
  adultPrice?: number | null,
): FormattedDiscountTag[] {
  if (!discountInfoMap || typeof discountInfoMap !== "object") {
    return [];
  }
  const map = discountInfoMap as Record<string, unknown>;
  const tags: FormattedDiscountTag[] = [];

  if (map.EARLY_BIRD && typeof map.EARLY_BIRD === "object") {
    const entry = map.EARLY_BIRD as Record<string, unknown>;
    const rate = typeof entry.discountRate === "number" ? entry.discountRate : null;
    tags.push(buildDiscountTag("EARLY_BIRD", rate, adultPrice));
  }
  if (map.COLLEGE_STUDENT && typeof map.COLLEGE_STUDENT === "object") {
    const entry = map.COLLEGE_STUDENT as Record<string, unknown>;
    const rate = typeof entry.discountRate === "number" ? entry.discountRate : null;
    tags.push(buildDiscountTag("COLLEGE_STUDENT", rate, adultPrice));
  }
  return tags;
}

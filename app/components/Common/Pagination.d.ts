import type { ComponentType } from "react";

/** Types for Pagination.jsx, so screens can import the file on its own. */
declare const Pagination: ComponentType<{
  currentPage: number;
  onPageChange: (page: number) => void;
  paginationState: { total: number; totalPages: number; nextPage: boolean };
  disabled?: boolean;
  borderRadius?: string;
  border?: string;
  borderWidth?: string;
}>;

export default Pagination;

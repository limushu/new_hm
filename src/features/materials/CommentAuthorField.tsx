export const defaultCommentAuthor = '案笺案件助手';

export default function CommentAuthorField({
  value,
  onChange,
  disabled,
  label = '批注署名',
}: {
  value: string;
  onChange: (name: string) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <label className="comment-author-field">
      <span>{label}</span>
      <input
        type="text"
        maxLength={80}
        value={value}
        placeholder="输入署名"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export default function PlaceholderV21({ icon, title, text }) {
  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center space-y-3 max-w-md">
        <i className={`${icon} text-4xl text-blue-600`}/>
        <h3 className="text-xl font-bold text-slate-900">{title}</h3>
        <p className="text-xs text-slate-500">{text}</p>
      </div>
    </div>
  );
}

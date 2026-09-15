import sql from "mssql/msnodesqlv8.js";
const cfg={server:"SRV-SAGE\\SAGE",database:"House",driver:"msnodesqlv8",options:{trustedConnection:true}};
(async()=>{
  try{
    await sql.connect(cfg);
    const result=await sql.query("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME LIKE 'F_%STOC%'");
    console.log(result.recordset);
  }catch(e){console.error(e);}finally{sql.close();}
})();

import React, { useState } from 'react'
import { sendRequest } from '../utils/Helpers/HelpersMethod';
import JSZip from 'jszip';
import { toast, ToastContainer } from 'react-toastify';

function BackupRestore() {
  const zip = new JSZip();
  const [isSubmitting, setIsSubmitting] = useState(false);


  const handleBackup = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const result = await sendRequest('/db/backup', 'POST');
      if (!result.success) {
        toast.error(result.message || "Unable to back up data");
        return;
      }
      const date = new Date();
      const fileName = date.getDate() + '-' + Number(date.getMonth() + 1) + '-' + date.getFullYear() + '.zip';
      zip.file('data.json', JSON.stringify(result.data));
      const content = await zip.generateAsync({ type: 'blob' });
      const url = window.URL.createObjectURL(content);
      var a = document.createElement("a");
      document.body.appendChild(a);
      a.style = "display:none";
      a.href = url;
      a.download = fileName;
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();
    } catch (error) {
      toast.error(error.message || "Unable to back up data");
    } finally {
      setIsSubmitting(false);
    }
  }

  const handleRestore = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      const result = await window.showman.chooseRestoreArchive();
      const archivePath = result?.[0];
      if (!archivePath) return;
      const resp = await sendRequest('/db/restore', 'POST', { path: archivePath });
      resp.success ? toast.info(resp.message, {
        position: "bottom-center",
        autoClose: 1000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: false,
        draggable: false,
        theme: "colored",
      }) : toast.error(resp.message, {
        position: "bottom-center",
        autoClose: 1000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: false,
        draggable: false,
        theme: "colored",
      });
    } catch (error) {
      toast.error(error.message || "Unable to restore data");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className='m-8 space-x-3 flex'>
      <ToastContainer />
      <button
        className='cursor-pointer bg-white border-[3px] shadow-lg shadow-black/45 w-1/2 h-12 rounded-md font-semibold'
        onClick={handleBackup}
        disabled={isSubmitting}
      >Backup</button>
      <button
        className='cursor-pointer bg-white border-[3px] shadow-lg shadow-black/45 w-1/2 h-12 rounded-md font-semibold'
        onClick={handleRestore}
        disabled={isSubmitting}
      >Restore</button>
    </div>
  )
}

export default BackupRestore